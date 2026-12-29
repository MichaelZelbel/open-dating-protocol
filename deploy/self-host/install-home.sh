#!/usr/bin/env bash
set -Eeuo pipefail

source_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
self_host="$source_dir/deploy/self-host"
# shellcheck source=deploy/self-host/read-secret-file.sh
source "$self_host/read-secret-file.sh"
# shellcheck source=deploy/self-host/pds-user.sh
source "$self_host/pds-user.sh"
# shellcheck source=deploy/self-host/service-packages.sh
source "$self_host/service-packages.sh"
default_settings=/root/odp-home.env
default_partners=/root/odp-partners.json
# Exists from the moment this installer generates the partner key until a run has told the operator about it.
partner_key_pending="$default_partners.key-not-yet-given"

usage() {
  cat <<'EOF'
Install a complete Open Dating Protocol home on a fresh Ubuntu 24.04 (or Debian 12) server.

  sudo bash deploy/self-host/install-home.sh

Run it with no arguments and it asks what it needs: the two DNS names, a contact email,
the mail account for sending, and the dating app whose adult check it should trust. It
installs Docker, Node, Caddy and everything else itself, creates every secret it can, checks
that DNS, the mail account and the app's age-check endpoint really work, and starts the home.

Unattended runs pass the same answers as flags or ODP_* environment variables:
  --pds-host H            ODP_PDS_HOST           name of the account server, e.g. pds.example.org
  --accounts-host H       ODP_ACCOUNTS_HOST      name of the invite/admission service (default accounts.<domain>)
  --home-name N           ODP_HOME_NAME          name shown to members (default "Open Dating Protocol")
  --contact-email E       ODP_CONTACT_EMAIL      operator contact address
  --email-from E          ODP_EMAIL_FROM         sender of reset and invite mail (default no-reply@<domain>)
  --smtp-url-file F       root-owned mode-600 file with one SMTP URL (URL-encode special characters)
  --smtp-url URL          ODP_SMTP_URL           deprecated flag, use --smtp-url-file
  --authority-email E     ODP_AUTHORITY_EMAIL    account email of the dating Space authority (default: contact)
  --recovery-did DID      ODP_AUTHORITY_RECOVERY_DID   public did:key of a recovery key you made elsewhere
  --print-recovery-key-once   generate the recovery key here, show it once on the terminal (never in a log or
                              on standard output), never store it. Needs a terminal; without one the
                              installer stops before a key is made: use --recovery-did, or ssh -t
  --partner-id ID --partner-origin URL --partner-verify-url URL [--partner-secret-file F]
                          ODP_PARTNER_ID / _ORIGIN / _VERIFY_URL / _SECRET   one trusted app (secret is
                          generated when omitted and shown at the end)
  --partner-name N        ODP_PARTNER_NAME       with --partner-id: the app's name as members see it (optional)
  --partner-public-jwk-file F   ODP_PARTNER_PUBLIC_JWK_FILE   with --partner-id: a file with the app's PUBLIC P-256 signing
                          key (a JWK with a kid, without "d"). Optional, but without the name and this key members
                          cannot share their profile with the app: the app is not listed at /v1/apps
  --partner-secret S      deprecated flag, use --partner-secret-file (a root-owned mode-600 file)
  --partners-file F       ODP_PARTNERS_FILE      JSON for several apps or the Supabase adapter (see partners.example.json)
  --home-app-id ID        ODP_HOME_APP_ID        default app (cherishly, or the only one)
  --pds-port N            ODP_PDS_PORT           local PDS port (default 31338)
  --server-ip IP          this server's public address, when it cannot be detected
  --non-interactive       never ask; fail listing every missing answer
  --skip-dns-check  --skip-smtp-check  --skip-partner-check    skip one outside check (not advised)
  --prerequisites-only    install Docker, Node, Caddy and the rest, then stop

An existing settings file in the old format still works:
  sudo bash deploy/self-host/install-home.sh /root/odp-home.env
Answers are saved to /root/odp-home.env (mode 600), or back into the settings file you gave,
so rerunning the command reuses them (name the same file again in that case).
EOF
}

# The installers below rely on ordinary file modes (a private umask once made npm create a
# node_modules directory the service user could not read).
umask 022
die() { printf '%s\n' "$1" >&2; exit "${2:-1}"; }
log() { printf '==> %s\n' "$*"; }
# The partner file of an earlier run is reused. Partner settings given again are fine when they match it (a run that
# stopped early, repeated with the same command); when they differ the run is refused, and if that earlier run's
# generated key has not been given to the app yet, the refusal says so.
reuse_partner_file() {
  if [[ -n "${ODP_PARTNER_ID:-}" ]] && ! python3 - "$default_partners" <<'PY'
import json, os, sys
partners = json.load(open(sys.argv[1]))
entry = partners.get(os.environ['ODP_PARTNER_ID']) if isinstance(partners, dict) else None
if not isinstance(entry, dict):
    sys.exit(1)
for key, name in (('origin', 'ODP_PARTNER_ORIGIN'), ('verifyUrl', 'ODP_PARTNER_VERIFY_URL'), ('secret', 'ODP_PARTNER_SECRET')):
    if os.environ.get(name) and entry.get(key) != os.environ[name]:
        sys.exit(1)
PY
  then
    if [[ -e "$partner_key_pending" ]]; then
      echo "Note: the partner key an earlier run generated has not been given to the app yet. It is in $default_partners (mode 600, readable by root only)." >&2
    fi
    die "$default_partners already exists with other settings than the ones given; pass --partners-file, give the same settings, or remove it." 2
  fi
  log "Using the trusted app configuration already in $default_partners."
}


# ---- arguments: flags beat environment variables beat the settings file --------------------
declare -A given=()
for name in ODP_PDS_HOST ODP_ACCOUNTS_HOST ODP_HOME_NAME ODP_CONTACT_EMAIL ODP_EMAIL_FROM ODP_SMTP_URL \
  ODP_AUTHORITY_EMAIL ODP_AUTHORITY_RECOVERY_DID ODP_AUTHORITY_PASSWORD ODP_PARTNER_ID ODP_PARTNER_ORIGIN \
  ODP_PARTNER_VERIFY_URL ODP_PARTNER_SECRET ODP_PARTNER_NAME ODP_PARTNER_PUBLIC_JWK_FILE ODP_PARTNERS_FILE ODP_HOME_APP_ID ODP_PDS_PORT ODP_SERVER_IP; do
  [[ -z "${!name:-}" ]] || given[$name]="${!name}"
done
settings_file='' smtp_url_file='' partner_secret_file=''
non_interactive=false; prerequisites_only=false; print_key_once=false
skip_dns=false; skip_smtp=false; skip_partner=false
while (($#)); do
  flag="$1"
  value_flag() { [[ -n "$2" ]] || die "Missing value for $flag." 2; given[$1]="$2"; }
  case "$flag" in
    --help|-h) usage; exit 0 ;;
    --pds-host) value_flag ODP_PDS_HOST "${2:-}"; shift 2 ;;
    --accounts-host) value_flag ODP_ACCOUNTS_HOST "${2:-}"; shift 2 ;;
    --home-name) value_flag ODP_HOME_NAME "${2:-}"; shift 2 ;;
    --contact-email) value_flag ODP_CONTACT_EMAIL "${2:-}"; shift 2 ;;
    --email-from) value_flag ODP_EMAIL_FROM "${2:-}"; shift 2 ;;
    --smtp-url)
      value_flag ODP_SMTP_URL "${2:-}"; smtp_url_file=''; shift 2
      printf 'Deprecated: pass --smtp-url-file to keep the SMTP password out of process arguments.\n' >&2 ;;
    --smtp-url-file) smtp_url_file="${2:-}"; [[ -n "$smtp_url_file" ]] || die "Missing value for $flag." 2; shift 2 ;;
    --authority-email) value_flag ODP_AUTHORITY_EMAIL "${2:-}"; shift 2 ;;
    --recovery-did) value_flag ODP_AUTHORITY_RECOVERY_DID "${2:-}"; shift 2 ;;
    --partner-id) value_flag ODP_PARTNER_ID "${2:-}"; shift 2 ;;
    --partner-origin) value_flag ODP_PARTNER_ORIGIN "${2:-}"; shift 2 ;;
    --partner-verify-url) value_flag ODP_PARTNER_VERIFY_URL "${2:-}"; shift 2 ;;
    --partner-name) value_flag ODP_PARTNER_NAME "${2:-}"; shift 2 ;;
    --partner-public-jwk-file) value_flag ODP_PARTNER_PUBLIC_JWK_FILE "${2:-}"; shift 2 ;;
    --partner-secret)
      value_flag ODP_PARTNER_SECRET "${2:-}"; partner_secret_file=''; shift 2
      printf 'Deprecated: pass --partner-secret-file to keep the partner key out of process arguments.\n' >&2 ;;
    --partner-secret-file) partner_secret_file="${2:-}"; [[ -n "$partner_secret_file" ]] || die "Missing value for $flag." 2; shift 2 ;;
    --partners-file) value_flag ODP_PARTNERS_FILE "${2:-}"; shift 2 ;;
    --home-app-id) value_flag ODP_HOME_APP_ID "${2:-}"; shift 2 ;;
    --pds-port) value_flag ODP_PDS_PORT "${2:-}"; shift 2 ;;
    --server-ip) value_flag ODP_SERVER_IP "${2:-}"; shift 2 ;;
    --print-recovery-key-once) print_key_once=true; shift ;;
    --non-interactive|--yes|-y) non_interactive=true; shift ;;
    --skip-dns-check) skip_dns=true; shift ;;
    --skip-smtp-check) skip_smtp=true; shift ;;
    --skip-partner-check) skip_partner=true; shift ;;
    --prerequisites-only) prerequisites_only=true; shift ;;
    -*) usage >&2; exit 2 ;;
    *) [[ -z "$settings_file" ]] || { usage >&2; exit 2; }; settings_file="$1"; shift ;;
  esac
done
[[ "${EUID:-$(id -u)}" -eq 0 ]] || { usage >&2; die 'Run this installer with sudo.' 2; }

if [[ -n "$smtp_url_file" ]]; then
  given[ODP_SMTP_URL]="$(read_secret_file --smtp-url-file "$smtp_url_file")"
  [[ "${given[ODP_SMTP_URL]}" =~ ^smtps?:// ]] || die 'The SMTP address must start with smtp:// or smtps://.' 2
fi
if [[ -n "$partner_secret_file" ]]; then
  given[ODP_PARTNER_SECRET]="$(read_secret_file --partner-secret-file "$partner_secret_file")"
  [[ ${#given[ODP_PARTNER_SECRET]} -ge 32 && "${given[ODP_PARTNER_SECRET]}" != replace-with* ]] ||
    die 'The partner secret must be at least 32 characters and not a placeholder.' 2
fi

if $prerequisites_only; then exec bash "$self_host/install-prerequisites.sh"; fi

log 'Installing the base tools (Python 3, curl, OpenSSL).'
bash "$self_host/install-prerequisites.sh" --base-only

# ---- settings file -------------------------------------------------------------------------
if [[ -z "$settings_file" && -f "$default_settings" ]]; then
  settings_file="$default_settings"
  log "Reusing the answers saved in $default_settings."
fi
if [[ -n "$settings_file" ]]; then
  [[ -f "$settings_file" ]] || die "Settings file not found: $settings_file" 2
  settings_file="$(realpath "$settings_file")"
  [[ "$(stat -c %u:%a "$settings_file")" == 0:600 ]] || die 'Home config must be root-owned, mode 600.'
  # The root-owned operator configuration is an explicit input. A mail account in the environment is one of the
  # answers given now (kept in `given` above), so only the file's own is read here.
  ODP_SMTP_URL=''
  # shellcheck disable=SC1090
  source "$settings_file"
fi
# The mail account an earlier run saved passed its check; one given now has not been tried yet.
file_smtp="${ODP_SMTP_URL:-}"
for name in "${!given[@]}"; do printf -v "$name" '%s' "${given[$name]}"; done
export ODP_LAB_PLC_NETWORK ODP_LAB_PLC_HOST_URL

config=/etc/open-dating-protocol
pds=/opt/open-dating-protocol-pds
app=/opt/open-dating-protocol-admission
data=/var/lib/open-dating-protocol

# ---- questions -----------------------------------------------------------------------------
interactive=false
if ! $non_interactive && [[ -t 0 && -t 1 ]]; then interactive=true; fi
missing=()
domain='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
email='^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$'

# ask VAR LABEL DEFAULT REGEX HINT FLAG [secret]
ask() {
  local var="$1" label="$2" def="$3" re="$4" hint="$5" flag="$6" secret="${7:-}" reply
  [[ -z "${!var:-}" ]] || return 0
  if ! $interactive; then
    if [[ -n "$def" ]]; then printf -v "$var" '%s' "$def"; else missing+=("$flag ($var)"); fi
    return 0
  fi
  while :; do
    if [[ -n "$secret" ]]; then read -r -s -p "$label: " reply; echo; else
      read -r -p "$label${def:+ [$def]}: " reply; fi
    reply="${reply:-$def}"
    if [[ -n "$reply" && ( -z "$re" || "$reply" =~ $re ) ]]; then printf -v "$var" '%s' "$reply"; return 0; fi
    echo "  $hint"
  done
}

ask ODP_PDS_HOST 'Name of the account server (DNS name you control, e.g. pds.example.org)' '' "$domain" \
  'Use a full lower-case domain name.' --pds-host
pds_default=''
if [[ -n "${ODP_PDS_HOST:-}" && "$ODP_PDS_HOST" =~ $domain ]]; then
  if [[ "$ODP_PDS_HOST" == pds.*.* ]]; then pds_default="accounts.${ODP_PDS_HOST#pds.}"; else pds_default=""; fi
fi
ask ODP_ACCOUNTS_HOST 'Name of the invite and admission service' "$pds_default" "$domain" \
  'Use a full lower-case domain name, different from the account server.' --accounts-host
ask ODP_HOME_NAME 'Name members see for this home' 'Open Dating Protocol' '^[^[:cntrl:]]{1,80}$' \
  'Use a short, single-line name.' --home-name
ask ODP_CONTACT_EMAIL 'Operator contact email' '' "$email" 'Use an email address.' --contact-email
mail_domain="${ODP_CONTACT_EMAIL:-}"; mail_domain="${mail_domain#*@}"
ask ODP_EMAIL_FROM 'Sender address for password-reset and invite mail' "no-reply@${mail_domain:-}" "$email" \
  'Use an email address.' --email-from
# ask_smtp [FAILED ADDRESS]: asks for the mail account and builds ODP_SMTP_URL from the answers; the parts of an
# address that failed are offered as the defaults, so only the mistyped one needs typing again.
ask_smtp() {
  local host='' port='' user=''
  if [[ -n "${1:-}" ]]; then
    # In the environment, not on the command line: every user of this server can list command lines.
    { read -r host; read -r port; read -r user; } < <(FAILED_SMTP_URL="$1" python3 - <<'PY'
import os, urllib.parse
try:
    parts = urllib.parse.urlparse(os.environ['FAILED_SMTP_URL'])
    if '@' in parts.path + parts.query + parts.fragment: raise ValueError
    found = parts.hostname or '', parts.port or '', urllib.parse.unquote(parts.username or '')
except ValueError:  # an address that cannot be read has no parts to offer
    found = '', '', ''
print(*found, sep='\n')
PY
)
  fi
  echo 'Mail account the home sends through (any SMTP provider; the home cannot reset passwords without it).'
  _smtp_host='' _smtp_port='' _smtp_user='' _smtp_pass=''
  ask _smtp_host 'SMTP server name (e.g. smtp.example.org)' "$host" '^[A-Za-z0-9.-]+$' 'Enter a host name.' --smtp-url
  ask _smtp_port 'SMTP port (465 = implicit TLS, 587 = STARTTLS)' "${port:-465}" '^[0-9]{1,5}$' 'Enter a port number.' --smtp-url
  ask _smtp_user 'SMTP user name' "$user" '' 'Enter the user name.' --smtp-url
  ask _smtp_pass 'SMTP password (not shown)' '' '' 'Enter the password.' --smtp-url secret
  export _smtp_host _smtp_port _smtp_user _smtp_pass
  ODP_SMTP_URL="$(python3 - <<'PY'
import os, urllib.parse
host, port, user, password = (os.environ[k] for k in ('_smtp_host', '_smtp_port', '_smtp_user', '_smtp_pass'))
scheme = 'smtps' if port == '465' else 'smtp'
print(f"{scheme}://{urllib.parse.quote(user, safe='')}:{urllib.parse.quote(password, safe='')}@{host}:{port}/")
PY
)"
  unset _smtp_pass _smtp_host _smtp_port _smtp_user
}
if [[ -z "${ODP_SMTP_URL:-}" ]] && $interactive; then ask_smtp; fi
[[ -n "${ODP_SMTP_URL:-}" ]] || missing+=('--smtp-url-file (or ODP_SMTP_URL)')
# A home that exists keeps the authority account it was made with: that is the default, not the contact address.
if [[ -z "${ODP_AUTHORITY_EMAIL:-}" && -f "$config/authority.env" ]]; then
  ODP_AUTHORITY_EMAIL="$(sed -n 's/^ODP_SPACE_AUTHORITY_EMAIL=//p' "$config/authority.env")"
fi
ODP_AUTHORITY_EMAIL="${ODP_AUTHORITY_EMAIL:-${ODP_CONTACT_EMAIL:-}}"
ODP_PDS_PORT="${ODP_PDS_PORT:-31338}"
ODP_HOME_APP_ID="${ODP_HOME_APP_ID:-}"

# The optional name and public signing key of the app (see check-app-key.py). Without both, members cannot share their
# profile with the app. A file that is not a public P-256 key is refused with the reason.
ODP_PARTNER_PUBLIC_JWK=''
load_partner_key() {  # $1: file; sets ODP_PARTNER_PUBLIC_JWK or returns 1 with the reason printed
  ODP_PARTNER_PUBLIC_JWK="$(python3 "$self_host/check-app-key.py" "$1")" || { ODP_PARTNER_PUBLIC_JWK=''; return 1; }
}
ask_partner_details() {
  if [[ -z "${ODP_PARTNER_NAME:-}" ]] && $interactive; then
    read -r -p "Name members see for that app, e.g. First Client (Enter to skip: members cannot share their profile with it until it has a name and a key): " ODP_PARTNER_NAME
  fi
  [[ -z "${ODP_PARTNER_NAME:-}" || ( ${#ODP_PARTNER_NAME} -le 80 && "$ODP_PARTNER_NAME" != *[[:cntrl:]]* ) ]] ||
    die 'Use a short, single-line name for the app (at most 80 characters).' 2
  if [[ -z "${ODP_PARTNER_PUBLIC_JWK_FILE:-}" ]] && $interactive; then
    read -r -p "File with the app's PUBLIC signing key (a JWK file; Enter to skip): " ODP_PARTNER_PUBLIC_JWK_FILE
  fi
  while [[ -n "${ODP_PARTNER_PUBLIC_JWK_FILE:-}" ]] && ! load_partner_key "$ODP_PARTNER_PUBLIC_JWK_FILE"; do
    $interactive || die 'Give --partner-public-jwk-file a file with the PUBLIC P-256 key of the app, or leave it out.' 2
    read -r -p "Another file (Enter to skip): " ODP_PARTNER_PUBLIC_JWK_FILE
  done
  export ODP_PARTNER_NAME ODP_PARTNER_PUBLIC_JWK
}
# One trusted dating app, asked or taken from flags; several apps need a partners file.
partner_secret_generated=''
export ODP_PARTNER_ID ODP_PARTNER_ORIGIN ODP_PARTNER_VERIFY_URL ODP_PARTNER_SECRET
if [[ -z "${ODP_PARTNERS_FILE:-}" ]]; then
  ODP_PARTNERS_FILE="$default_partners"
  if [[ ! -f "$default_partners" ]]; then
    if [[ -z "${ODP_PARTNER_ID:-}" ]] && $interactive; then
      echo 'The dating app whose adult check this home trusts. It must expose an HTTPS endpoint that'
      echo 'verifies its own signed-in user is an adult (see FULL-HOME.md). More apps can be added later.'
    fi
    ask ODP_PARTNER_ID 'Short id for that app (lower case, e.g. first-client)' '' '^[a-z][a-z0-9-]{1,40}$' \
      'Start with a letter; letters, digits and dashes only.' --partner-id
    ask ODP_PARTNER_ORIGIN 'App web address (https://...)' '' '^https://[^/[:space:]]+$' \
      'Use an https:// address without a path.' --partner-origin
    ask ODP_PARTNER_VERIFY_URL 'App adult-check endpoint (https://...)' '' '^https://[^[:space:]]+$' \
      'Use the full https:// address of the endpoint.' --partner-verify-url
    ask_partner_details
    if [[ -z "${ODP_PARTNER_SECRET:-}" ]]; then
      ODP_PARTNER_SECRET="$(openssl rand -hex 32)"; partner_secret_generated=yes
    fi
    if ((${#missing[@]} == 0)); then
      python3 - "$default_partners" <<'PY'
import json, os, sys
partner = {'type': 'http-adult', 'origin': os.environ['ODP_PARTNER_ORIGIN'],
           'verifyUrl': os.environ['ODP_PARTNER_VERIFY_URL'], 'secret': os.environ['ODP_PARTNER_SECRET']}
if os.environ.get('ODP_PARTNER_NAME'): partner['name'] = os.environ['ODP_PARTNER_NAME']
if os.environ.get('ODP_PARTNER_PUBLIC_JWK'): partner['profilePublicJwk'] = json.loads(os.environ['ODP_PARTNER_PUBLIC_JWK'])
fd = os.open(sys.argv[1], os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, 'w') as handle:
    json.dump({os.environ['ODP_PARTNER_ID']: partner}, handle, indent=2); handle.write('\n')
PY
      # A run that stops before the end must not make the operator forget that this key has to be given to the app.
      if [[ "$partner_secret_generated" == yes ]]; then install -m 0600 /dev/null "$partner_key_pending"; fi
    fi
  else
    reuse_partner_file
    # A name and key given now complete an app an earlier run saved without them (they are never replaced).
    if [[ -n "${ODP_PARTNER_ID:-}" && ( -n "${ODP_PARTNER_NAME:-}" || -n "${ODP_PARTNER_PUBLIC_JWK_FILE:-}" ) ]]; then
      ask_partner_details
      python3 - "$default_partners" <<'PY'
import json, os, sys
path = sys.argv[1]
partners = json.load(open(path))
entry = partners[os.environ['ODP_PARTNER_ID']]
for field, value in (('name', os.environ.get('ODP_PARTNER_NAME')),
                     ('profilePublicJwk', json.loads(os.environ['ODP_PARTNER_PUBLIC_JWK']) if os.environ.get('ODP_PARTNER_PUBLIC_JWK') else None)):
    if value is None or value == '':
        continue
    if field in entry and entry[field] != value:
        raise SystemExit(f'{path} already has a different {field} for this app; edit the file, or remove it.')
    entry[field] = value
with open(path + '.new', 'w') as handle:
    json.dump(partners, handle, indent=2); handle.write('\n')
os.chmod(path + '.new', 0o600)
os.replace(path + '.new', path)
PY
    fi
  fi
fi

if ((${#missing[@]})); then
  printf 'Missing answers (give them as flags or environment variables, or run without --non-interactive):\n' >&2
  printf '  %s\n' "${missing[@]}" >&2
  exit 2
fi

# ---- validation of what was given ----------------------------------------------------------
[[ "$ODP_PDS_HOST" =~ $domain && "$ODP_ACCOUNTS_HOST" =~ $domain && "$ODP_PDS_HOST" != "$ODP_ACCOUNTS_HOST" ]] ||
  die 'The account server and the admission service need two different, full domain names.' 2
[[ "$ODP_CONTACT_EMAIL" =~ $email && "$ODP_AUTHORITY_EMAIL" =~ $email && "$ODP_EMAIL_FROM" =~ $email ]] ||
  die 'Contact, authority and sender need to be email addresses.' 2
[[ "$ODP_SMTP_URL" =~ ^smtps?:// ]] || die 'The SMTP address must start with smtp:// or smtps://.' 2
[[ ${#ODP_HOME_NAME} -le 80 && "$ODP_HOME_NAME" != *[[:cntrl:]]* ]] ||
  die 'Use a short, single-line name for the home.' 2
[[ -f "$ODP_PARTNERS_FILE" && "$(stat -c %u:%a "$ODP_PARTNERS_FILE")" == 0:600 ]] ||
  die 'Partners JSON must be root-owned, mode 600.'
bash "$self_host/check-home-port.sh" "$ODP_PDS_PORT"

current_home_app=''
if [[ -f "$config/admission.env" ]]; then
  current_home_app="$(sed -n 's/^ODP_HOME_APP_ID=//p' "$config/admission.env")"
fi
ODP_HOME_APP_ID="$(python3 - "$ODP_PARTNERS_FILE" "${ODP_HOME_APP_ID:-$current_home_app}" <<'PY'
import json,re,sys
partners=json.load(open(sys.argv[1]))
if not isinstance(partners,dict) or not partners: raise SystemExit('Configure at least one trusted adult partner')
home_app = sys.argv[2]
if not home_app:
    if 'cherishly' in partners:
        home_app = 'cherishly'
    elif len(partners) == 1:
        home_app = next(iter(partners))
if home_app not in partners:
    raise SystemExit('ODP_HOME_APP_ID must name a partner in the home configuration')
for name,partner in partners.items():
    if not re.fullmatch(r'[a-z][a-z0-9-]{1,40}',name): raise SystemExit('Invalid partner id')
    if not isinstance(partner,dict) or not partner.get('origin','').startswith('https://'):
        raise SystemExit('Each partner needs an HTTPS origin')
    if partner.get('type')=='http-adult':
        if not partner.get('verifyUrl','').startswith('https://') or len(partner.get('secret',''))<32 or partner['secret'].startswith('replace-with'):
            raise SystemExit('Each HTTP adult adapter needs HTTPS and a real server-to-server secret')
    elif partner.get('type')=='supabase-adult':
        if not partner.get('url','').startswith('https://') or not partner.get('publicKey') or not partner.get('serviceKey'):
            raise SystemExit('Incomplete Supabase adult adapter')
    else: raise SystemExit('Unsupported adult adapter')
print(home_app)
PY
)"
if [[ -n "$current_home_app" && "$current_home_app" != "$ODP_HOME_APP_ID" ]]; then
  echo 'Existing home app differs; changing it requires reconciling profile sharing policies.' >&2; exit 1
fi

# The authority password and recovery identity belong to a home once created.
if [[ -z "${ODP_AUTHORITY_PASSWORD:-}" ]]; then
  if [[ -f "$config/authority.env" ]]; then
    ODP_AUTHORITY_PASSWORD="$(sed -n 's/^ODP_SPACE_AUTHORITY_PASSWORD=//p' "$config/authority.env")"
  else
    ODP_AUTHORITY_PASSWORD="$(openssl rand -hex 32)"
  fi
fi
if [[ -z "${ODP_AUTHORITY_RECOVERY_DID:-}" && -f "$config/authority.env" ]]; then
  ODP_AUTHORITY_RECOVERY_DID="$(sed -n 's/^ODP_SPACE_AUTHORITY_RECOVERY_DID=//p' "$config/authority.env")"
fi
[[ ${#ODP_AUTHORITY_PASSWORD} -ge 32 && "$ODP_AUTHORITY_PASSWORD" != replace-with* ]] ||
  die 'The authority password must be at least 32 characters and not a placeholder.' 2
# The home's names and port belong to it once it exists: its accounts, its apps and its proxy all carry them. A
# different one is refused before this run has saved or changed anything; a saved one would stop every later run.
# home_differs: prints what differs from the home on this server, and succeeds when something does.
home_differs() {
  local found
  [[ -f "$config/pds.env" ]] || return 1
  found="$(sed -n 's/^PDS_HOSTNAME=//p' "$config/pds.env")"
  if [[ "$found" != "$ODP_PDS_HOST" ]]; then echo "its account server is $found, not $ODP_PDS_HOST (--pds-host)"; return 0; fi
  found="$(sed -n 's/^PDS_LOCAL_PORT=//p' "$config/deploy.env")"
  if [[ "$found" != "$ODP_PDS_PORT" ]]; then echo "its local PDS port is $found, not $ODP_PDS_PORT (--pds-port)"; return 0; fi
  [[ -f "$config/admission.env" ]] || return 1
  found="$(sed -n 's#^ODP_ACCOUNTS_ORIGIN=https://##p' "$config/admission.env")"
  if [[ -n "$found" && "$found" != "$ODP_ACCOUNTS_HOST" ]]; then echo "its invite and admission service is $found, not $ODP_ACCOUNTS_HOST (--accounts-host)"; return 0; fi
  return 1
}
if difference="$(home_differs)"; then
  echo "This server already has a home, and $difference. That cannot be changed here. Nothing was changed. Run this again with the home's own value; if you did not give the other one, correct it in ${settings_file:-$default_settings}." >&2
  exit 1
fi
pds_refuse_alpha_data "$data/pds"
# The authority account belongs to the home once it exists. A different value is refused here, before this run has
# saved or changed anything (a refusal later would leave pds.env and the saved answers already changed).
if [[ -f "$config/authority.env" ]]; then
  authority_differs=()
  [[ "$(sed -n 's/^ODP_SPACE_AUTHORITY_PASSWORD=//p' "$config/authority.env")" == "$ODP_AUTHORITY_PASSWORD" ]] || authority_differs+=('password')
  [[ "$(sed -n 's/^ODP_SPACE_AUTHORITY_RECOVERY_DID=//p' "$config/authority.env")" == "${ODP_AUTHORITY_RECOVERY_DID:-}" ]] || authority_differs+=('recovery key')
  [[ "$(sed -n 's/^ODP_SPACE_AUTHORITY_EMAIL=//p' "$config/authority.env")" == "$ODP_AUTHORITY_EMAIL" ]] || authority_differs+=('email address')
  if ((${#authority_differs[@]})); then
    echo "Existing authority credentials differ (${authority_differs[*]}): this home already has its own authority account, so a different one is refused. Nothing was changed. Leave --authority-email (and the recovery key and password) out, or give the saved values; changing them needs the explicit recovery/rotation procedure." >&2
    exit 1
  fi
fi

save_target="${settings_file:-$default_settings}"
if [[ -n "$settings_file" && "$settings_file" != "$default_settings" && ! -e "$settings_file.before-installer" ]]; then
  cp -p "$settings_file" "$settings_file.before-installer"  # the operator's own file, kept as written
fi
# save_settings [yes]: a new mail account is written only once it has passed its check; until then the one an earlier
# run saved stays. So a mistyped one is never reused silently by the next run, and never replaces one that works.
save_settings() {
  local old_umask value; old_umask="$(umask)"; umask 077
  {
    echo '# Written by install-home.sh. Root only. Rerun the installer to reuse these answers.'
    for name in ODP_PDS_HOST ODP_ACCOUNTS_HOST ODP_HOME_NAME ODP_CONTACT_EMAIL ODP_EMAIL_FROM ODP_SMTP_URL \
      ODP_AUTHORITY_EMAIL ODP_AUTHORITY_PASSWORD ODP_PARTNERS_FILE ODP_PDS_PORT ODP_HOME_APP_ID ODP_SERVER_IP; do
      value="${!name:-}"
      if [[ "$name" == ODP_SMTP_URL && "${1:-}" != yes ]] && ! $skip_smtp; then value="$file_smtp"; fi
      [[ -z "$value" ]] || printf '%s=%q\n' "$name" "$value"
    done
    [[ -z "${ODP_AUTHORITY_RECOVERY_DID:-}" ]] || printf 'ODP_AUTHORITY_RECOVERY_DID=%q\n' "$ODP_AUTHORITY_RECOVERY_DID"
    for name in ODP_LAB_PLC_NETWORK ODP_LAB_PLC_HOST_URL; do
      [[ -z "${!name:-}" ]] || printf '%s=%q\n' "$name" "${!name}"
    done
  } >"$save_target.new"
  chmod 0600 "$save_target.new"; mv "$save_target.new" "$save_target"
  umask "$old_umask"
}
save_settings

# ---- refusals that must happen before anything is installed ---------------------------------
if ! systemctl is-active --quiet odp-caddy.service; then
  python3 - <<'PY'
import socket
for port in (80, 443):
    with socket.socket() as sock:
        try: sock.bind(('0.0.0.0', port))
        except OSError: raise SystemExit(f'Port {port} is occupied; use an existing proxy integration instead')
PY
fi
if [[ ! -f "$config/pds.env" ]]; then
  python3 - <<'PY'
import socket
with socket.socket() as sock:
    try: sock.bind(('127.0.0.1', 31342))
    except OSError: raise SystemExit('Account service port 31342 is occupied')
PY
fi

# ---- what must exist outside this server ----------------------------------------------------
export ODP_SMTP_URL  # read from the environment by the check, never from its command line
log 'Checking DNS, the mail account and the dating app (before Docker, Node, Caddy or the home are installed).'
# One part at a time, so that a failure says which answer is wrong. $1: dns, smtp or partners.
preflight() {
  local args=(--pds-host "$ODP_PDS_HOST" --accounts-host "$ODP_ACCOUNTS_HOST" --email-from "$ODP_EMAIL_FROM" --partners-file "$ODP_PARTNERS_FILE")
  [[ -z "${ODP_SERVER_IP:-}" ]] || args+=(--server-ip "$ODP_SERVER_IP")
  case "$1" in
    dns) $skip_dns && return 0; args+=(--skip-smtp --skip-partners) ;;
    smtp) $skip_smtp && return 0; args+=(--skip-dns --skip-partners) ;;
    partners) $skip_partner && return 0; args+=(--skip-dns --skip-smtp) ;;
  esac
  python3 "$self_host/home-preflight.py" "${args[@]}"
}
# The one-app file this installer wrote itself: its address can be corrected by asking again.
own_partner_file() { [[ "$ODP_PARTNERS_FILE" == "$default_partners" ]]; }
check_outside_the_server() {
  local dns_ok mail_ok partner_ok reply origin verify pds_before accounts_before difference
  while :; do
    dns_ok=true mail_ok=true partner_ok=true
    preflight dns || dns_ok=false
    preflight smtp || mail_ok=false
    preflight partners || partner_ok=false
    if $dns_ok && $mail_ok && $partner_ok; then return 0; fi
    if ! $interactive; then
      $dns_ok || echo "The names in use are $ODP_PDS_HOST and $ODP_ACCOUNTS_HOST (saved as ODP_PDS_HOST and ODP_ACCOUNTS_HOST in $save_target). Fix the DNS records, or give the right names with --pds-host and --accounts-host." >&2
      $mail_ok || echo "The mail account was not accepted and was not saved. Give a corrected one with --smtp-url-file <file> (or ODP_SMTP_URL); it replaces the one in $save_target." >&2
      $partner_ok || echo "The app's addresses are in $ODP_PARTNERS_FILE (origin and verifyUrl of the app). Correct them there, or remove that file and give --partner-origin and --partner-verify-url again." >&2
      die 'Set up the items marked MISSING above, then run this installer again; your answers are saved.'
    fi
    if ! $dns_ok; then
      read -r -p "Account server name [$ODP_PDS_HOST] (Enter keeps it: add the DNS records first; type a name to change it): " reply
      if [[ "$reply" =~ $domain ]]; then
        pds_before="$ODP_PDS_HOST" accounts_before="$ODP_ACCOUNTS_HOST"
        ODP_PDS_HOST="$reply"
        read -r -p "Invite and admission service name [$ODP_ACCOUNTS_HOST]: " reply
        [[ ! "$reply" =~ $domain ]] || ODP_ACCOUNTS_HOST="$reply"
        if difference="$(home_differs)"; then
          echo "  This server already has a home, and $difference. The names stay as they were: correct their DNS records."
          ODP_PDS_HOST="$pds_before" ODP_ACCOUNTS_HOST="$accounts_before"
        else save_settings; fi
      fi
    fi
    if ! $mail_ok; then
      echo 'The mail account was not accepted. Please enter it again.'
      ask_smtp "$ODP_SMTP_URL"
      export ODP_SMTP_URL
    fi
    if ! $partner_ok; then
      if own_partner_file; then
        read -r origin verify < <(python3 - "$default_partners" <<'PY'
import json, sys
entry = next(iter(json.load(open(sys.argv[1])).values()))
print(entry.get('origin', ''), entry.get('verifyUrl', ''))
PY
)
        read -r -p "App web address [$origin]: " reply; origin="${reply:-$origin}"
        read -r -p "App adult-check endpoint [$verify]: " reply; verify="${reply:-$verify}"
        if [[ "$origin" =~ ^https://[^/[:space:]]+$ && "$verify" =~ ^https://[^[:space:]]+$ ]]; then
          python3 - "$default_partners" "$origin" "$verify" <<'PY'
import json, os, sys
path, origin, verify = sys.argv[1:4]
partners = json.load(open(path))
entry = next(iter(partners.values()))
entry['origin'], entry['verifyUrl'] = origin, verify
with open(path + '.new', 'w') as handle:
    json.dump(partners, handle, indent=2); handle.write('\n')
os.chmod(path + '.new', 0o600)
os.replace(path + '.new', path)
PY
        else echo '  Use https:// addresses (the web address without a path).'; fi
      else
        read -r -p "Correct the app's addresses in $ODP_PARTNERS_FILE, then press Enter to check again: " _
      fi
    fi
    resolvectl flush-caches >/dev/null 2>&1 || true  # a negative DNS answer may still be cached
  done
}
check_outside_the_server
save_settings yes

# Tells the operator that the generated partner key must be given to the app. It is repeated by every run
# until one has finished, so a run that stopped half-way cannot make it forgotten. The key itself is printed
# only to a terminal; into a log it would be copied everywhere, so there only the file holding it is named.
announce_partner_key() {
  [[ -e "$partner_key_pending" && "$ODP_PARTNERS_FILE" == "$default_partners" && -f "$default_partners" ]] || return 0
  local id secret
  { read -r id; read -r secret; } < <(python3 - "$default_partners" <<'PY'
import json, sys
partners = json.load(open(sys.argv[1]))
name, partner = next((n, p) for n, p in partners.items() if p.get('type') == 'http-adult')
print(name); print(partner['secret'])
PY
)
  echo
  echo "Configure the app '${id}' with the shared key this installer generated. This home sends it in the"
  echo "X-ODP-Partner-Key header when it calls the app's age-check endpoint, and the app must reject calls without it."
  if [[ -t 1 ]]; then
    echo "  X-ODP-Partner-Key: ${secret}"
    echo "(Also stored in $default_partners, readable by root only.)"
  else
    echo "The key is not printed here because this output is not a terminal. Read it as root from the \"secret\" field of"
    echo "$default_partners (mode 600)."
  fi
  rm -f "$partner_key_pending"
}

# ---- the recovery key: its private half never stays on this server --------------------------
# The key is shown on the operator's terminal and nowhere else. Standard output often ends up in a log
# (cloud-init, a CI run, `| tee`), so the key never goes there, in an interactive run or any other.
recovery_terminal() { { : >/dev/tty; } 2>/dev/null; }
show_recovery_key() {  # $1: the file holding the key
  {
    echo
    echo '================ SAVE THIS RECOVERY KEY NOW. IT IS SHOWN ONCE AND ERASED. ================'
    cat "$1"
    echo '==========================================================================================='
  } >/dev/tty
}
shown_key=''
cleanup_key() { [[ -z "$shown_key" ]] || { shred -u "$shown_key" 2>/dev/null || rm -f "$shown_key"; shown_key=''; }; }
trap cleanup_key EXIT
if [[ -z "${ODP_AUTHORITY_RECOVERY_DID:-}" ]]; then
  generate=false
  if $interactive; then
    cat <<'EOF'

The recovery key
  Your home's account identities are anchored on a public registry. If this server is ever lost or
  attacked, only the holder of the recovery key can take them back. Its secret half must NOT stay
  on this server. Two ways:
    1) Make it here: this installer creates it, shows it ONCE, you put it in a password manager
       or vault, and it is erased from the server. Only the public part is kept here.
    2) Bring your own: you already made one elsewhere and paste its public did:key (starts did:key:z).
EOF
    read -r -p 'Choose 1 or 2 [1]: ' choice
    until [[ "${choice:-1}" == 1 || "${choice:-1}" == 2 ]]; do read -r -p 'Please type 1 or 2: ' choice; done
    if [[ "${choice:-1}" == 2 ]]; then
      ask ODP_AUTHORITY_RECOVERY_DID 'Public recovery did:key' '' '^did:key:z[A-Za-z0-9]{20,}$' 'It starts with did:key:z.' --recovery-did
    else generate=true; fi
  elif $print_key_once; then generate=true
  else
    die 'Give --recovery-did <public did:key> (made elsewhere), or --print-recovery-key-once to create one here and print it once.' 2
  fi
  if $generate; then
    # Stop before any key exists when there is nowhere safe to show it.
    recovery_terminal || die 'There is no terminal to show the recovery key on, and it must never be written to a log. Give --recovery-did <public did:key> (made elsewhere), or run this installer from a terminal (over ssh, use ssh -t).' 2
    [[ -d /dev/shm && -w /dev/shm ]] || die 'No memory-backed storage (/dev/shm) to hold the key; use --recovery-did instead.'
    shown_key="$(mktemp -u /dev/shm/odp-recovery.XXXXXXXX)"
    ODP_AUTHORITY_RECOVERY_DID="$(python3 "$self_host/make-recovery-key.py" "$shown_key")"
    show_recovery_key "$shown_key"
    if $interactive; then
      reply=''
      until [[ "$reply" == 'saved' ]]; do read -r -p "Type 'saved' once it is stored somewhere other than this server: " reply; done
    fi
    cleanup_key
    echo "Recovery key erased from this server. Its public part is $ODP_AUTHORITY_RECOVERY_DID"
  fi
fi
[[ "$ODP_AUTHORITY_RECOVERY_DID" =~ ^did:key:z[A-Za-z0-9]{20,}$ ]] || die 'Use a real public did:key recovery DID.' 2
save_settings yes

# ---- everything this server lacks -----------------------------------------------------------
bash "$self_host/install-prerequisites.sh"
if [[ -n "${ODP_LAB_PLC_NETWORK:-}" || -n "${ODP_LAB_PLC_HOST_URL:-}" ]]; then
  [[ "${ODP_LAB_PLC_NETWORK:-}" == 'odp-spaces-alpha-safe-net' &&
     "${ODP_LAB_PLC_HOST_URL:-}" =~ ^http://127\.0\.0\.1:[0-9]+$ &&
     "$(docker network inspect --format '{{.Internal}}' odp-spaces-alpha-safe-net 2>/dev/null)" == true ]] || {
    echo 'Private PLC test hook requires the isolated ODP lab network and loopback PLC bridge.' >&2; exit 2;
  }
fi
for command in docker npm node caddy python3 systemctl curl setfacl useradd; do
  command -v "$command" >/dev/null || { echo "Missing $command" >&2; exit 1; }
done
[[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 24 ]] || { echo 'Node 24 or newer is required.' >&2; exit 1; }

if [[ -f "$config/pds.env" ]]; then
  bash "$source_dir/deploy/self-host/install.sh" --resume
else
  bash "$source_dir/deploy/self-host/install.sh" --hostname "$ODP_PDS_HOST" --contact "$ODP_CONTACT_EMAIL" --port "$ODP_PDS_PORT"
fi
export ODP_PDS_HOST ODP_ACCOUNTS_HOST ODP_CONTACT_EMAIL ODP_EMAIL_FROM ODP_SMTP_URL
export ODP_AUTHORITY_PASSWORD ODP_AUTHORITY_RECOVERY_DID ODP_AUTHORITY_EMAIL
export ODP_HOME_APP_ID ODP_HOME_NAME
# The nightly backup stops the PDS and reads the settings and the data under this lock. Without it, this run could
# start the server in the middle of a copy.
pds_take_lock
python3 - "$config" <<'PY'
import os,sys
from pathlib import Path
root=Path(sys.argv[1])
def update(path,values):
    lines=path.read_text().splitlines()
    for name,value in values.items():
        if '\n' in value or '\r' in value: raise SystemExit(f'Invalid newline in {name}')
        lines=[line for line in lines if not line.startswith(name+'=')]
        lines.append(name+'='+value)
    path.write_text('\n'.join(lines)+'\n')
    path.chmod(0o600)
update(root/'pds.env',{
    'PDS_BLOB_UPLOAD_LIMIT':'16777216',
    # The beta PDS prepares every account for Spaces in the background (an encryption key published to the
    # account's DID document). Say so explicitly, so a later image cannot change it unnoticed.
    'PDS_SPACES_MIGRATION':'enabled',
    'PDS_EMAIL_SMTP_URL':os.environ['ODP_SMTP_URL'],
    'PDS_EMAIL_FROM_ADDRESS':os.environ['ODP_EMAIL_FROM'],
    'PDS_CONTACT_EMAIL_ADDRESS':os.environ['ODP_CONTACT_EMAIL'],
    'PDS_SERVICE_NAME':os.environ['ODP_HOME_NAME'],
    'PDS_HOME_URL':'https://'+os.environ['ODP_ACCOUNTS_HOST'],
    'PDS_LOGO_URL':'https://'+os.environ['ODP_ACCOUNTS_HOST']+'/logo.svg',
    'PDS_SUPPORT_URL':'mailto:'+os.environ['ODP_CONTACT_EMAIL'],
    'PDS_EMAIL_DISABLE_CONFIRMATION_LINK':'true',
    **({'PDS_DID_PLC_URL':'http://odp-spaces-alpha-safe-plc:3000','PDS_CRAWLERS':'',
        'PDS_DEV_MODE':'true'}
       if os.environ.get('ODP_LAB_PLC_NETWORK') else {}),
})
authority={
    'ODP_SPACE_AUTHORITY_PASSWORD':os.environ['ODP_AUTHORITY_PASSWORD'],
    'ODP_SPACE_AUTHORITY_RECOVERY_DID':os.environ['ODP_AUTHORITY_RECOVERY_DID'],
    'ODP_SPACE_AUTHORITY_EMAIL':os.environ['ODP_AUTHORITY_EMAIL'],
}
authority_path=root/'authority.env'
if authority_path.exists():
    current=dict(line.split('=',1) for line in authority_path.read_text().splitlines() if '=' in line)
    if any(current.get(name)!=value for name,value in authority.items()):
        raise SystemExit('Existing authority credentials differ; use the explicit recovery/rotation procedure')
else:
    authority_path.write_text('\n'.join(name+'='+value for name,value in authority.items())+'\n')
    authority_path.chmod(0o600)
PY
docker compose --env-file "$config/deploy.env" -f "$pds/compose.yaml" up --detach --force-recreate --no-deps pds >/dev/null
if [[ -n "${ODP_LAB_PLC_NETWORK:-}" ]]; then
  docker network connect "$ODP_LAB_PLC_NETWORK" odp-pds 2>/dev/null ||
    [[ "$(docker inspect odp-pds --format '{{index .NetworkSettings.Networks "odp-spaces-alpha-safe-net"}}' 2>/dev/null)" != '<no value>' ]] || exit 1
fi
for _ in {1..60}; do curl --silent --fail --max-time 2 "http://127.0.0.1:${ODP_PDS_PORT}/xrpc/_health" >/dev/null && break; sleep 1; done
curl --silent --show-error --fail "http://127.0.0.1:${ODP_PDS_PORT}/xrpc/_health" >/dev/null
bash "$source_dir/deploy/self-host/install-authority.sh"
pds_release_lock

install -d -m 0755 "$app"
install_service_packages "$source_dir/deploy/authority-service" "$app"
for file in package.json package-lock.json server.mjs apps-config.mjs authority-session.mjs membership-store.mjs profile-directory.mjs intimate-access.mjs register-client.mjs register-existing-client.mjs; do
  install -m 0644 "$source_dir/deploy/authority-service/$file" "$app/$file"
done
install -m 0750 "$source_dir/deploy/authority-service/member-policy.mjs" "$app/member-policy.mjs"
# The optional fictional example loader and its fixtures, for an operator to run by hand.
install -m 0750 "$source_dir/deploy/authority-service/examples.mjs" "$app/examples.mjs"
install -m 0644 "$source_dir/fixtures/demo-profiles.json" "$app/demo-profiles.json"
install -m 0644 "$source_dir/fixtures/demo-clip.mp4" "$app/demo-clip.mp4"
install -m 0755 "$source_dir/deploy/self-host/authority-health-generic.sh" "$app/health.sh"
id odp-admission >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin odp-admission
# The backup stops the account service while it copies this folder, so it must not be started or written meanwhile.
pds_take_lock
install -d -m 0700 -o odp-admission -g odp-admission "$data/admission"
# After a restore the files carry the account number of the old server.
chown -hR odp-admission:odp-admission "$data/admission"
setfacl -m u:odp-admission:--x "$data"
install -m 0600 -o odp-admission -g odp-admission "$ODP_PARTNERS_FILE" "$data/admission/partners.json"
export ODP_ADMISSION_DATA="$data/admission" ODP_LOCAL_PORT="$ODP_PDS_PORT"
python3 - "$config" <<'PY'
import json,os,sys
from pathlib import Path
root=Path(sys.argv[1]);pds=dict(line.split('=',1) for line in (root/'pds.env').read_text().splitlines() if '=' in line)
space=json.loads((root/'space.json').read_text())
values={
  'PDS_ADMIN_PASSWORD':pds['PDS_ADMIN_PASSWORD'],
  'ODP_PDS_URL':'http://127.0.0.1:'+os.environ['ODP_LOCAL_PORT'],
  'ODP_PUBLIC_PDS_URL':'https://'+os.environ['ODP_PDS_HOST'],
  'ODP_ACCOUNTS_ORIGIN':'https://'+os.environ['ODP_ACCOUNTS_HOST'],
  'ODP_HOME_APP_ID':os.environ['ODP_HOME_APP_ID'],
  'ODP_SPACE_URI':space['spaceUri'],
  'ODP_SPACE_AUTHORITY_DID':space['authorityDid'],
  'ODP_SPACE_AUTHORITY_HANDLE':space['authorityHandle'],
  'ODP_SPACE_AUTHORITY_PASSWORD':os.environ['ODP_AUTHORITY_PASSWORD'],
  'ODP_ADMISSION_DB':os.environ['ODP_ADMISSION_DATA']+'/admission.sqlite',
  'ODP_PARTNERS_FILE':os.environ['ODP_ADMISSION_DATA']+'/partners.json',
  **({'ODP_PLC_URL':os.environ['ODP_LAB_PLC_HOST_URL'],'ODP_ALLOW_LOCAL_PLC':'true'}
     if os.environ.get('ODP_LAB_PLC_HOST_URL') else {}),
}
path=root/'admission.env'
lines=path.read_text().splitlines() if path.exists() else []
for key,value in values.items():
    lines=[line for line in lines if not line.startswith(key+'=')]
    lines.append(key+'='+value)
path.write_text('\n'.join(lines)+'\n')
path.chmod(0o600)
PY
node_bin="$(command -v node)"
sed "s#ExecStart=/usr/bin/env node #ExecStart=${node_bin} #" \
  "$source_dir/deploy/authority-service/odp-authority-service.service" \
  > /etc/systemd/system/odp-authority-service.service
chmod 0644 /etc/systemd/system/odp-authority-service.service
install -m 0644 "$source_dir/deploy/authority-service/odp-authority-health.service" /etc/systemd/system/
install -m 0644 "$source_dir/deploy/authority-service/odp-authority-health.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now odp-authority-service.service odp-authority-health.timer >/dev/null
systemctl restart odp-authority-service.service
for _ in {1..60}; do curl --silent --fail --max-time 2 http://127.0.0.1:31342/health >/dev/null && break; sleep 1; done
curl --silent --show-error --fail http://127.0.0.1:31342/health >/dev/null

python3 - "$data/admission/partners.json" <<'PY' | while read -r partner; do
import json,sys
for name in json.load(open(sys.argv[1])): print(name)
PY
  token_file="$config/partner-${partner}-feed-token"
  if [[ -f "$token_file" ]]; then
    node "$app/register-existing-client.mjs" "$partner" "$data/admission/admission.sqlite" "$token_file" >/dev/null
  elif [[ -f "$data/admission/${partner}-feed-token" ]]; then
    node "$app/register-existing-client.mjs" "$partner" "$data/admission/admission.sqlite" "$data/admission/${partner}-feed-token" >/dev/null
    install -m 0600 -o root -g root "$data/admission/${partner}-feed-token" "$token_file"
  else
    node "$app/register-client.mjs" "$partner" "$data/admission/admission.sqlite" "$token_file" >/dev/null
    chmod 0600 "$token_file"
  fi
done
pds_release_lock

caddy_bin="$(command -v caddy)"
export ODP_CADDY_BIN="$caddy_bin" ODP_PDS_PORT
python3 "$source_dir/deploy/self-host/render-home-proxy.py" "$config"
"$caddy_bin" validate --config "$config/Caddyfile" --adapter caddyfile >/dev/null
id odp-caddy >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin odp-caddy
install -d -m 0700 -o odp-caddy -g odp-caddy "$data/caddy"
setfacl -m u:odp-caddy:--x "$config" "$data"
setfacl -m u:odp-caddy:r-- "$config/Caddyfile"
install -m 0644 "$config/odp-caddy.service" /etc/systemd/system/odp-caddy.service
systemctl daemon-reload
systemctl enable --now odp-caddy.service >/dev/null
systemctl restart odp-caddy.service
systemctl is-active --quiet odp-caddy.service
echo 'Complete ODP home installed: PDS, dating Space authority, admission/feed, TLS proxy, health and local backups.'
echo "The Space URI is stored in $config/space.json; partner feed tokens are root-only in $config."

# ---- the end of the run: what answers, and what only the operator can still do --------------
echo
echo 'Local health checks'
echo "  account server  $(curl --silent --fail --max-time 5 "http://127.0.0.1:${ODP_PDS_PORT}/xrpc/_health")"
echo "  admission API   $(curl --silent --fail --max-time 5 http://127.0.0.1:31342/health)"
if [[ "$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 5 "http://127.0.0.1:31340/?domain=${ODP_PDS_HOST}")" == 200 ]]; then
  echo '  certificate permission service approves the account server name'
fi
echo 'Public HTTPS'
# Caddy was restarted a moment ago, and a new name gets its certificate on the first request: ask a few times before saying no.
if curl --silent --fail --max-time 10 --retry 8 --retry-delay 2 --retry-max-time 40 --retry-all-errors "https://${ODP_PDS_HOST}/xrpc/_health" >/dev/null 2>&1; then
  echo "  https://${ODP_PDS_HOST} answers with a valid certificate"
else
  echo "  https://${ODP_PDS_HOST} does not answer yet. Caddy requests the certificate on the first visit;"
  echo '  this needs the DNS records to point here and ports 80 and 443 open to the internet.'
fi
announce_partner_key
# An app without a name and a public key signs members up but is not listed at /v1/apps: say so once, plainly.
python3 - "$data/admission/partners.json" "$ODP_PARTNERS_FILE" <<'PY'
import json, sys
partners = json.load(open(sys.argv[1]))
unlisted = [name for name, entry in partners.items() if not (entry.get('profilePublicJwk') and str(entry.get('name', '')).strip())]
if unlisted:
    print()
    print(f"Members cannot share their profile with {', '.join(unlisted)} yet: the app's name and public signing key are missing in {sys.argv[2]}. "
          'Add "name" and "profilePublicJwk" to its entry (FULL-HOME.md, section "Let members share their profile with the app"), then run this installer again.')
PY
echo
echo 'Still yours to do: send one real password-reset email before announcing the home.'
if [[ ! -f "$config/offsite-backup.env" ]] && ! compgen -G "$config/offsite-backup.d/*.env" >/dev/null; then
  echo 'Set up the off-host encrypted backup too (install-offsite-sender.sh / install-offsite-receiver.sh on another machine).'
fi
