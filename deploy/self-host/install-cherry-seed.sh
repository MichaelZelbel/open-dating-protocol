#!/usr/bin/env bash
set -Eeuo pipefail

source_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
self_host="$source_dir/deploy/self-host"
# shellcheck source=deploy/self-host/read-secret-file.sh
source "$self_host/read-secret-file.sh"
# shellcheck source=deploy/self-host/pds-rate-limits.sh
source "$self_host/pds-rate-limits.sh"
# shellcheck source=deploy/self-host/pds-user.sh
source "$self_host/pds-user.sh"
cherry="$source_dir/deploy/cherry-seed"
home_config=/etc/open-dating-protocol
home_data=/var/lib/open-dating-protocol
answers_dir=/etc/cherry-seed
state_root=/var/lib/cherry-seed
# The home's own files: its saved answers, and the partners file it reads on every update. The app's entry lives in
# the home's partners file, never in a file of the app's, so removing the app cannot break the home's next update.
home_settings_default=/root/odp-home.env
home_partners_default=/root/odp-partners.json
apps_backup_dir=$home_data/apps
backup_script=/opt/open-dating-protocol-pds/cherry-seed-app-backup.sh

usage() {
  cat <<'EOF'
Install Cherry Seed, the open sample dating app, on a fresh Ubuntu 24.04 (or Debian 12) server.

  sudo bash deploy/self-host/install-cherry-seed.sh

Run it with no arguments and it asks what it needs: the app's name, look and purpose, its domain, a
contact email, the mail account for sending, and the home for its members' profiles (install one on this
server too, or use a home already on this server). It installs Docker, Node, Caddy and the rest through
install-prerequisites.sh, creates every secret it can (never printing one), runs the app as a service that
starts on boot, puts Caddy in front with HTTPS, checks that DNS and the mail account work before it starts,
and ends by printing the address. Keep this checkout where it is: the service runs from it.

Unattended runs pass the same answers as flags or CHERRY_SEED_* environment variables:
  --name N              CHERRY_SEED_NAME           the app's name (default "Cherry Seed")
  --look ID             CHERRY_SEED_LOOK           look preset: cherry-seed (default), harbour or meadow
  --purpose TEXT        CHERRY_SEED_PURPOSE        what the app is for (kept with your answers; the app has no setting for it yet)
  --domain D            CHERRY_SEED_DOMAIN         the app's domain; the API answers at api.<domain>
  --contact-email E     CHERRY_SEED_CONTACT_EMAIL  your contact address: members see it, and their reports go to it
  --email-from E        CHERRY_SEED_EMAIL_FROM     sender of sign-up mail (asked for; required with --non-interactive)
  --smtp-url-file F     root-owned mode-600 file with one SMTP URL (URL-encode special characters)
  --smtp-url URL        CHERRY_SEED_SMTP_URL       deprecated flag, use --smtp-url-file
  --home local|existing CHERRY_SEED_HOME           install a home on this server too (default), or use the home
                                                   already installed on this server. With the name of a home that is
                                                   already here, local does the same as existing
  --home-pds-host H     CHERRY_SEED_HOME_PDS_HOST  the home's account server name, e.g. pds.example.org
  --home-accounts-host H CHERRY_SEED_HOME_ACCOUNTS_HOST   the home's admission service name (default accounts.<rest of pds name>)
  --home-name N         CHERRY_SEED_HOME_NAME      name members see for a NEW home (default: the app's name)
  --authority-email E   CHERRY_SEED_AUTHORITY_EMAIL    authority account email of a NEW home (default: contact)
  --recovery-did DID | --print-recovery-key-once      the recovery key of a NEW home, shown once on the terminal (never in a log), as install-home.sh asks
  --home-settings-file F CHERRY_SEED_HOME_SETTINGS_FILE   with --home existing: the settings file the home was installed
                                                   with, when it is not /root/odp-home.env
  --app-id ID           CHERRY_SEED_APP_ID         the id the app has at its home (default: the name as a slug)
  --app-port N --api-port N   CHERRY_SEED_APP_PORT / CHERRY_SEED_API_PORT   loopback ports (default 3000 and 54321)
  --server-ip IP        this server's public address, when it cannot be detected
  --non-interactive     never ask; fail listing every missing answer
  --skip-dns-check  --skip-smtp-check    skip one outside check (not advised)
  --no-email-confirm    TEST SWITCH: confirm every sign-up at once, without mail, so the installed instance can be tried
                        with no mail account that works. Refused for a real domain (anything but a name ending in
                        .test, .example, .invalid, .localhost, .local or .internal, or example.com/.net/.org) unless
                        --allow-real-domain is also given. Never saved: a rerun without it requires confirmation again.
  --dry-run             print every step, file and command, with secrets as placeholders; change nothing

Answers are saved to /etc/cherry-seed/<name>.env (mode 600); running the command again reuses them, keeps
every secret and all data, and updates the instance. Answers given again (ports, look, domain) change the app;
its id cannot change. The name says which app is meant: another name installs a second app beside the first, with
its own data, and needs its own domain and ports. A home that is already on this server keeps its own name,
contact, sender, mail account and authority: only the app's entry is added to the home's partners file. To change
those of the home, run install-home.sh. A home for members of another operator
is not supported in this release: it needs an age-check endpoint that Cherry Seed does not have yet.

The app's data is snapshotted every night at 03:00 UTC (database, uploaded files, secrets) into
/var/lib/open-dating-protocol/apps/<name>, which the home's backup at 03:15 takes into its archive.
EOF
}

umask 022
die() { printf '%s\n' "$1" >&2; exit "${2:-1}"; }

# ---- arguments: flags beat environment variables beat the saved answers --------------------
declare -A given=()
for name in CHERRY_SEED_NAME CHERRY_SEED_LOOK CHERRY_SEED_PURPOSE CHERRY_SEED_DOMAIN CHERRY_SEED_CONTACT_EMAIL \
  CHERRY_SEED_EMAIL_FROM CHERRY_SEED_SMTP_URL CHERRY_SEED_HOME CHERRY_SEED_HOME_PDS_HOST \
  CHERRY_SEED_HOME_ACCOUNTS_HOST CHERRY_SEED_HOME_NAME CHERRY_SEED_AUTHORITY_EMAIL CHERRY_SEED_RECOVERY_DID \
  CHERRY_SEED_APP_ID CHERRY_SEED_APP_PORT CHERRY_SEED_API_PORT CHERRY_SEED_SERVER_IP CHERRY_SEED_HOME_SETTINGS_FILE; do
  [[ -z "${!name:-}" ]] || given[$name]="${!name}"
done
dry_run=false non_interactive=false print_key_once=false skip_dns=false skip_smtp=false smtp_url_file=''
no_email_confirm=false allow_real_domain=false
while (($#)); do
  flag="$1"
  value_flag() { [[ -n "$2" ]] || die "Missing value for $flag." 2; given[$1]="$2"; }
  case "$flag" in
    --help|-h) usage; exit 0 ;;
    --name) value_flag CHERRY_SEED_NAME "${2:-}"; shift 2 ;;
    --look) value_flag CHERRY_SEED_LOOK "${2:-}"; shift 2 ;;
    --purpose) value_flag CHERRY_SEED_PURPOSE "${2:-}"; shift 2 ;;
    --domain) value_flag CHERRY_SEED_DOMAIN "${2:-}"; shift 2 ;;
    --contact-email) value_flag CHERRY_SEED_CONTACT_EMAIL "${2:-}"; shift 2 ;;
    --email-from) value_flag CHERRY_SEED_EMAIL_FROM "${2:-}"; shift 2 ;;
    --smtp-url)
      value_flag CHERRY_SEED_SMTP_URL "${2:-}"; smtp_url_file=''; shift 2
      printf 'Deprecated: pass --smtp-url-file to keep the SMTP password out of process arguments.\n' >&2 ;;
    --smtp-url-file) smtp_url_file="${2:-}"; [[ -n "$smtp_url_file" ]] || die "Missing value for $flag." 2; shift 2 ;;
    --home) value_flag CHERRY_SEED_HOME "${2:-}"; shift 2 ;;
    --home-pds-host) value_flag CHERRY_SEED_HOME_PDS_HOST "${2:-}"; shift 2 ;;
    --home-accounts-host) value_flag CHERRY_SEED_HOME_ACCOUNTS_HOST "${2:-}"; shift 2 ;;
    --home-name) value_flag CHERRY_SEED_HOME_NAME "${2:-}"; shift 2 ;;
    --authority-email) value_flag CHERRY_SEED_AUTHORITY_EMAIL "${2:-}"; shift 2 ;;
    --recovery-did) value_flag CHERRY_SEED_RECOVERY_DID "${2:-}"; shift 2 ;;
    --app-id) value_flag CHERRY_SEED_APP_ID "${2:-}"; shift 2 ;;
    --app-port) value_flag CHERRY_SEED_APP_PORT "${2:-}"; shift 2 ;;
    --api-port) value_flag CHERRY_SEED_API_PORT "${2:-}"; shift 2 ;;
    --server-ip) value_flag CHERRY_SEED_SERVER_IP "${2:-}"; shift 2 ;;
    --home-settings-file) value_flag CHERRY_SEED_HOME_SETTINGS_FILE "${2:-}"; shift 2 ;;
    --print-recovery-key-once) print_key_once=true; shift ;;
    --non-interactive|--yes|-y) non_interactive=true; shift ;;
    --no-email-confirm) no_email_confirm=true; shift ;;
    --allow-real-domain) allow_real_domain=true; shift ;;
    --skip-dns-check) skip_dns=true; shift ;;
    --skip-smtp-check) skip_smtp=true; shift ;;
    --dry-run) dry_run=true; shift ;;
    *) usage >&2; exit 2 ;;
  esac
done
if ! $dry_run; then
  [[ "${EUID:-$(id -u)}" -eq 0 ]] || { usage >&2; die 'Run this installer with sudo (or add --dry-run to see what it would do).' 2; }
fi
if [[ -n "$smtp_url_file" ]]; then
  given[CHERRY_SEED_SMTP_URL]="$(read_secret_file --smtp-url-file "$smtp_url_file")"
fi
[[ "$source_dir" != *[[:space:]]* ]] || die 'Keep this checkout at a path without spaces: the service runs from it.' 2

# ---- helpers that make a dry run change nothing ----------------------------------------------
step() { printf '==> %s\n' "$*"; }
# run COMMAND...: executed, or in a dry run only printed.
run() {
  if $dry_run; then printf '    $'; printf ' %q' "$@"; printf '\n'; else "$@"; fi
}
# put_file PATH MODE OWNER TEXT: written atomically with its mode; a dry run lists it with its text.
put_file() {
  local path="$1" mode="$2" owner="$3" text="$4"
  if $dry_run; then
    printf '    file %s (mode %s, owner %s):\n' "$path" "$mode" "$owner"
    printf '%s\n' "$text" | sed 's/^/      | /'
    return 0
  fi
  install -d -m 0755 "$(dirname "$path")"
  ( umask 077; printf '%s\n' "$text" >"$path.new" )
  chmod "$mode" "$path.new"; chown "$owner" "$path.new"; mv "$path.new" "$path"
}

# ---- saved answers ---------------------------------------------------------------------------
slug_of() {
  local slug
  slug="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//' | cut -c1-30 | sed -E 's/-+$//')"
  [[ "$slug" =~ ^[a-z][a-z0-9-]*$ ]] || return 1
  printf '%s' "$slug"
}
name="${given[CHERRY_SEED_NAME]:-}"
if [[ -z "$name" ]] && ! $non_interactive && [[ -t 0 && -t 1 ]]; then
  read -r -p 'Name of the app [Cherry Seed]: ' name
fi
name="${name:-Cherry Seed}"
slug="$(slug_of "$name")" || die 'The name must start with a letter and contain letters or digits.' 2
answers="$answers_dir/$slug.env"
if [[ -f "$answers" ]]; then
  [[ "$(stat -c %u:%a "$answers")" == 0:600 ]] || die "$answers must be root-owned, mode 600."
  # The root-owned file of the answers an earlier run saved is an explicit input.
  # shellcheck disable=SC1090
  source "$answers"
  step "Reusing the answers saved in $answers."
fi
# The mail account an earlier run saved passed its check; one given now has not been tried yet.
saved_smtp="${CHERRY_SEED_SMTP_URL:-}"
CHERRY_SEED_NAME="$name"
for key in "${!given[@]}"; do printf -v "$key" '%s' "${given[$key]}"; done

# ---- questions -------------------------------------------------------------------------------
interactive=false
if ! $non_interactive && [[ -t 0 && -t 1 ]]; then interactive=true; fi
missing=()
domain_re='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
email_re='^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$'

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

ask CHERRY_SEED_LOOK 'Look preset (cherry-seed, harbour or meadow)' cherry-seed '^(cherry-seed|harbour|meadow)$' \
  'Choose cherry-seed, harbour or meadow.' --look
ask CHERRY_SEED_PURPOSE 'What is the app for (one line)' 'An open sample dating app' '^[^[:cntrl:]]{1,200}$' \
  'Use a short, single-line text.' --purpose
ask CHERRY_SEED_DOMAIN "The app's domain (a DNS name you control, e.g. dates.example.org)" '' "$domain_re" \
  'Use a full lower-case domain name.' --domain
ask CHERRY_SEED_CONTACT_EMAIL 'Contact email (members see it, and their reports go to it)' '' "$email_re" 'Use an email address.' --contact-email
# The sender is a setting of its own: an unattended run that omits it is told so; a person is offered a suggestion.
email_from_default=''
if $interactive; then email_from_default="no-reply@${CHERRY_SEED_DOMAIN:-example.org}"; fi
ask CHERRY_SEED_EMAIL_FROM 'Sender address for sign-up mail' "$email_from_default" "$email_re" \
  'Use an email address.' --email-from
# ask_smtp [FAILED ADDRESS]: asks for the mail account and builds CHERRY_SEED_SMTP_URL from the answers; the parts
# of an address that failed are offered as the defaults, so only the mistyped one needs typing again.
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
  echo 'Mail account the app sends sign-up mail through (any SMTP provider).'
  _smtp_host='' _smtp_port='' _smtp_user='' _smtp_pass=''
  ask _smtp_host 'SMTP server name (e.g. smtp.example.org)' "$host" '^[A-Za-z0-9.-]+$' 'Enter a host name.' --smtp-url
  ask _smtp_port 'SMTP port (465 = implicit TLS, 587 = STARTTLS)' "${port:-465}" '^[0-9]{1,5}$' 'Enter a port number.' --smtp-url
  ask _smtp_user 'SMTP user name' "$user" '' 'Enter the user name.' --smtp-url
  ask _smtp_pass 'SMTP password (not shown)' '' '' 'Enter the password.' --smtp-url secret
  export _smtp_host _smtp_port _smtp_user _smtp_pass
  CHERRY_SEED_SMTP_URL="$(python3 - <<'PY'
import os, urllib.parse
host, port, user, password = (os.environ[k] for k in ('_smtp_host', '_smtp_port', '_smtp_user', '_smtp_pass'))
scheme = 'smtps' if port == '465' else 'smtp'
print(f"{scheme}://{urllib.parse.quote(user, safe='')}:{urllib.parse.quote(password, safe='')}@{host}:{port}/")
PY
)"
  unset _smtp_pass _smtp_host _smtp_port _smtp_user
}
if [[ -z "${CHERRY_SEED_SMTP_URL:-}" ]] && $interactive; then ask_smtp; fi
[[ -n "${CHERRY_SEED_SMTP_URL:-}" ]] || missing+=('--smtp-url-file (or CHERRY_SEED_SMTP_URL)')
if [[ -z "${CHERRY_SEED_HOME:-}" ]] && $interactive; then
  cat <<'EOF'
The home keeps your members' profiles.
  1) Install a home on this server too (recommended)
  2) Use a home already installed on this server
EOF
  read -r -p 'Choose 1 or 2 [1]: ' choice
  until [[ "${choice:-1}" == 1 || "${choice:-1}" == 2 ]]; do read -r -p 'Please type 1 or 2: ' choice; done
  if [[ "${choice:-1}" == 2 ]]; then CHERRY_SEED_HOME=existing; else CHERRY_SEED_HOME=local; fi
fi
CHERRY_SEED_HOME="${CHERRY_SEED_HOME:-local}"
[[ "$CHERRY_SEED_HOME" == local || "$CHERRY_SEED_HOME" == existing ]] || die '--home must be local or existing.' 2
home_here=''  # the account server name of the home on this server, when there is one
if [[ -f "$home_config/pds.env" ]]; then home_here="$(sed -n 's/^PDS_HOSTNAME=//p' "$home_config/pds.env")"; fi
if [[ "$CHERRY_SEED_HOME" == existing ]]; then : "${CHERRY_SEED_HOME_PDS_HOST:=$home_here}"; fi
ask CHERRY_SEED_HOME_PDS_HOST "The home's account server name (e.g. pds.example.org)" '' "$domain_re" \
  'Use a full lower-case domain name.' --home-pds-host
on_this_server=false
if [[ -n "$home_here" && "$home_here" == "${CHERRY_SEED_HOME_PDS_HOST:-}" ]]; then on_this_server=true; fi
home_settings_file="${CHERRY_SEED_HOME_SETTINGS_FILE:-$home_settings_default}"
# A home that is already here belongs to its operator: `local` must not write this app's answers over its name,
# contact, sender and mail account. A server with only the PDS of install.sh has no such home yet: `local` completes it.
if [[ "$CHERRY_SEED_HOME" == local ]] && $on_this_server &&
   [[ -f "$home_config/admission.env" || ( -f "$home_config/authority.env" && -f "$home_settings_file" ) ]]; then
  CHERRY_SEED_HOME=existing
  step "The home $home_here is already on this server. It is updated with its own saved settings: its name, contact, sender and mail account stay as they are."
fi
if [[ "$CHERRY_SEED_HOME" == existing ]] && $on_this_server; then
  # What the app is told about the home comes from the home.
  CHERRY_SEED_HOME_NAME="$(sed -n 's/^PDS_SERVICE_NAME=//p' "$home_config/pds.env")"
  home_accounts="$(sed -n 's#^ODP_ACCOUNTS_ORIGIN=https://##p' "$home_config/admission.env" 2>/dev/null || true)"
  CHERRY_SEED_HOME_ACCOUNTS_HOST="${home_accounts:-${CHERRY_SEED_HOME_ACCOUNTS_HOST:-}}"
fi
accounts_default=''
if [[ "${CHERRY_SEED_HOME_PDS_HOST:-}" == pds.*.* ]]; then accounts_default="accounts.${CHERRY_SEED_HOME_PDS_HOST#pds.}"; fi
ask CHERRY_SEED_HOME_ACCOUNTS_HOST "The home's invite and admission service name" "$accounts_default" "$domain_re" \
  'Use a full lower-case domain name, different from the account server.' --home-accounts-host
CHERRY_SEED_HOME_NAME="${CHERRY_SEED_HOME_NAME:-$name}"
CHERRY_SEED_AUTHORITY_EMAIL="${CHERRY_SEED_AUTHORITY_EMAIL:-${CHERRY_SEED_CONTACT_EMAIL:-}}"
CHERRY_SEED_APP_ID="${CHERRY_SEED_APP_ID:-$slug}"
CHERRY_SEED_APP_PORT="${CHERRY_SEED_APP_PORT:-3000}"
CHERRY_SEED_API_PORT="${CHERRY_SEED_API_PORT:-54321}"

if ! $interactive && [[ "$CHERRY_SEED_HOME" == local && ! -f "$home_config/authority.env" && -z "${CHERRY_SEED_RECOVERY_DID:-}" ]] && ! $print_key_once; then
  missing+=('--recovery-did (CHERRY_SEED_RECOVERY_DID) or --print-recovery-key-once, for the new home')
fi
if $print_key_once && ! $dry_run && [[ "$CHERRY_SEED_HOME" == local && ! -f "$home_config/authority.env" && -z "${CHERRY_SEED_RECOVERY_DID:-}" ]] &&
   ! { : >/dev/tty; } 2>/dev/null; then
  # Checked here, before anything is installed: the key is shown on a terminal only.
  echo 'There is no terminal to show the home recovery key on, and it must never be written to a log. Give --recovery-did <public did:key> (CHERRY_SEED_RECOVERY_DID), or run this installer from a terminal (over ssh, use ssh -t).' >&2
  exit 2
fi
if ((${#missing[@]})); then
  printf 'Missing answers (give them as flags or environment variables, or run without --non-interactive):\n' >&2
  printf '  %s\n' "${missing[@]}" >&2
  exit 2
fi

# ---- validation of what was given -------------------------------------------------------------
[[ "$CHERRY_SEED_DOMAIN" =~ $domain_re ]] || die 'The domain must be a full lower-case domain name.' 2
[[ "$CHERRY_SEED_CONTACT_EMAIL" =~ $email_re && "$CHERRY_SEED_EMAIL_FROM" =~ $email_re && "$CHERRY_SEED_AUTHORITY_EMAIL" =~ $email_re ]] ||
  die 'Contact, sender and authority need to be email addresses.' 2
[[ "$CHERRY_SEED_SMTP_URL" =~ ^smtps?:// ]] || die 'The SMTP address must start with smtp:// or smtps://.' 2
[[ "$CHERRY_SEED_LOOK" =~ ^(cherry-seed|harbour|meadow)$ ]] || die '--look must be cherry-seed, harbour or meadow.' 2
[[ "$CHERRY_SEED_APP_ID" =~ ^[a-z][a-z0-9-]{1,40}$ ]] || die '--app-id must be 2-41 characters: a lowercase letter, then lowercase letters, digits or -.' 2
[[ "$CHERRY_SEED_APP_PORT" =~ ^[0-9]{4,5}$ && "$CHERRY_SEED_API_PORT" =~ ^[0-9]{4,5}$ && "$CHERRY_SEED_APP_PORT" != "$CHERRY_SEED_API_PORT" ]] ||
  die 'The app and API ports must be two different ports from 1024 to 65535.' 2
[[ "$CHERRY_SEED_HOME_PDS_HOST" =~ $domain_re && "$CHERRY_SEED_HOME_ACCOUNTS_HOST" =~ $domain_re &&
   "$CHERRY_SEED_HOME_PDS_HOST" != "$CHERRY_SEED_HOME_ACCOUNTS_HOST" ]] ||
  die "The home's account server and admission service need two different, full domain names." 2
[[ -z "${CHERRY_SEED_RECOVERY_DID:-}" || "$CHERRY_SEED_RECOVERY_DID" =~ ^did:key:z[A-Za-z0-9]{20,}$ ]] ||
  die 'Use a real public did:key recovery DID.' 2

# Anyone can sign up to an instance that confirms addresses without mail, so a real domain needs a second, deliberate flag.
test_domain_re='(^|\.)(example\.(com|net|org)|[a-z0-9-]+\.(test|example|invalid|localhost|local|internal))$'
if $no_email_confirm && ! $allow_real_domain && ! [[ "$CHERRY_SEED_DOMAIN" =~ $test_domain_re ]]; then
  die "--no-email-confirm lets anyone sign up with any address, unconfirmed. $CHERRY_SEED_DOMAIN looks like a real domain: use a test name (ending in .test, e.g. dates.example.test), or add --allow-real-domain if you mean it." 2
fi

if [[ "$CHERRY_SEED_HOME" == local && -n "$home_here" ]] && ! $on_this_server; then
  die "This server already has a home, $home_here, so a second one ($CHERRY_SEED_HOME_PDS_HOST) cannot be installed on it. To use the home that is here, run this again with --home existing --home-pds-host $home_here. Nothing was changed." 2
fi
if $on_this_server; then pds_refuse_alpha_data "$home_data/pds"; fi
# A home run by someone else would need an age-check endpoint the app does not have.
if [[ "$CHERRY_SEED_HOME" == existing ]] && ! $on_this_server; then
  die "$CHERRY_SEED_HOME_PDS_HOST is not a home installed on this server. A Cherry Seed instance joining a home run by someone else needs an age-check endpoint, which is not in this release. Choose the home on this server instead: run again with --home local." 2
fi

state="$state_root/$slug"
instance_env="$state/instance.env"
if [[ -e "$instance_env.restoring" && ! -e "$instance_env" ]]; then
  die "A restore of this app's data did not finish. Run restore-cherry-seed.sh again first (it starts over by itself), then this installer."
fi
unit="cherry-seed-$slug.service"
site_file="$home_config/sites/$slug.caddy"
# The home's partners file is the home's own (it saves the path in its settings and reads it on every update). Homes
# an older installer made may point at /etc/cherry-seed/<name>.partners.json: the next run moves them over.
old_partners_file="$answers_dir/$slug.partners.json"
saved_partners=''
home_partners="$home_partners_default"
if [[ "$CHERRY_SEED_HOME" != existing ]]; then
  home_settings_file="$home_settings_default"  # what install-home.sh reads when it is given no file
elif [[ ! -f "$home_settings_file" ]]; then
  die "The home on this server has no saved settings file ($home_settings_file). It was installed before the installer saved its answers, or from a settings file of its own. Either pass that file with --home-settings-file <file>, or run install-home.sh once more with the answers the home was installed with (it saves them), and then run this installer again. Nothing was changed." 2
fi
if [[ -f "$home_settings_file" ]]; then
  [[ "$(stat -c %u:%a "$home_settings_file")" == "${EUID:-$(id -u)}:600" ]] || die "$home_settings_file must be root-owned, mode 600." 2
  saved_partners="$(
    # The home's own root-owned answers file; the same file install-home.sh sources.
    # shellcheck disable=SC1090
    source "$home_settings_file" >/dev/null 2>&1 || true
    printf '%s' "${ODP_PARTNERS_FILE:-}")"
  case "$saved_partners" in ''|"$answers_dir"/*) ;; *) home_partners="$saved_partners" ;; esac
fi
partners_file="$home_partners"
feed_token_file="$home_config/partner-$CHERRY_SEED_APP_ID-feed-token"
redacted_smtp='smtps://<secret>@<smtp host>/'

# ---- the app's two names ----------------------------------------------------------------------
# domain_taken DOMAIN: prints who on this server already answers at DOMAIN or api.DOMAIN, and succeeds when somebody
# does. Caddy refuses a configuration that names a host twice, and then no site on this server starts again.
domain_taken() {
  python3 - "$1" "$site_file" "$CHERRY_SEED_HOME_PDS_HOST" "$CHERRY_SEED_HOME_ACCOUNTS_HOST" \
    "$home_config/Caddyfile" "$home_config"/sites/*.caddy <<'PY'
import re, sys
domain, own_file, pds, accounts, *files = sys.argv[1:]
names = [domain, f'api.{domain}']
for name in names:
    if name in (pds, accounts):
        print(f'{name} is a name of the home'); raise SystemExit(0)
for path in files:
    if path == own_file:
        continue
    try:
        with open(path, encoding='utf-8', errors='replace') as handle:
            lines = handle.read().splitlines()
    except OSError:
        continue
    depth = 0  # the names of a site stand outside all braces
    for line in lines:
        line = re.sub(r'(^|\s)#.*', '', line)
        if depth == 0:
            hosts = {re.sub(r'^https?://', '', word.lower()).split('/')[0].split(':')[0] for word in re.split(r'[\s,{}]+', line)}
            for name in names:
                if name in hosts:
                    print(f'{name} already has a site in {path}'); raise SystemExit(0)
        depth += line.count('{') - line.count('}')
raise SystemExit(1)
PY
}
if taken="$(domain_taken "$CHERRY_SEED_DOMAIN")"; then
  die "The app cannot use the domain $CHERRY_SEED_DOMAIN: $taken. Give this app a domain of its own with --domain. If you meant to update an app that is already here, give its name with --name (another name is another app). Nothing was changed." 2
fi

# ---- the app's two ports ----------------------------------------------------------------------
# port_is_free PORT: nothing listens on 127.0.0.1:PORT (the address the app publishes it on).
port_is_free() {
  python3 - "$1" <<'PY'
import socket, sys
with socket.socket() as sock:
    try: sock.bind(('127.0.0.1', int(sys.argv[1])))
    except OSError: raise SystemExit(1)
PY
}
# held_by_this_app PORT: a container of this very app publishes it.
held_by_this_app() {
  command -v docker >/dev/null 2>&1 &&
    docker ps --filter "label=com.docker.compose.project=cherry-seed-$slug" --format '{{.Ports}}' 2>/dev/null | grep -q "127\.0\.0\.1:$1->"
}
# Both ports must be free, or held by this app (a rerun), before anything is installed or started: a port that
# another app or program holds would otherwise show as a 502 after the install.
check_app_ports() {
  local port other
  [[ "$CHERRY_SEED_APP_PORT" != "$CHERRY_SEED_API_PORT" ]] || die 'The app and API ports must be two different ports.' 2
  for port in "$CHERRY_SEED_APP_PORT" "$CHERRY_SEED_API_PORT"; do
    for other in "$state_root"/*/instance.env; do
      [[ -e "$other" && "$other" != "$instance_env" ]] || continue
      if sed -n "s/^CS_\(APP\|API\|HOME\)_PORT='\(.*\)'$/\2/p" "$other" | grep -qx "$port"; then
        die "Port $port is already chosen by the app $(basename "$(dirname "$other")") on this server. Give this app other ports: --app-port N --api-port N (the defaults are 3000 and 54321). Nothing was changed." 2
      fi
    done
    if ! port_is_free "$port" && ! held_by_this_app "$port"; then
      die "Port $port on this server is used by another program. Give this app other ports: --app-port N --api-port N (the defaults are 3000 and 54321). Nothing was changed." 2
    fi
  done
}
if $dry_run; then
  echo "    check: ports $CHERRY_SEED_APP_PORT and $CHERRY_SEED_API_PORT on 127.0.0.1 are free, or held by this app"
else
  check_app_ports
fi

# ---- what the run will do ---------------------------------------------------------------------
if $dry_run; then
  echo 'Dry run: nothing below is done and nothing on this machine changes. Secrets appear as <placeholders>.'
  echo "  app \"$name\" (slug $slug, id $CHERRY_SEED_APP_ID) at https://$CHERRY_SEED_DOMAIN, API at https://api.$CHERRY_SEED_DOMAIN"
  echo "  home: $CHERRY_SEED_HOME ($CHERRY_SEED_HOME_PDS_HOST, $CHERRY_SEED_HOME_ACCOUNTS_HOST)"
  echo "  sender of sign-up mail: $CHERRY_SEED_EMAIL_FROM"
  if $no_email_confirm; then echo '  sign-ups are confirmed without mail (--no-email-confirm)'; fi
  echo "  home components: account server at https://$CHERRY_SEED_HOME_PDS_HOST, Space authority, admission service at https://$CHERRY_SEED_HOME_ACCOUNTS_HOST"
  echo '  HTTPS certificates (Let'"'"'s Encrypt, requested by Caddy on the first visit), one per host:'
  for cert_host in "$CHERRY_SEED_DOMAIN" "api.$CHERRY_SEED_DOMAIN" "$CHERRY_SEED_HOME_PDS_HOST" "$CHERRY_SEED_HOME_ACCOUNTS_HOST"; do
    echo "    certificate: $cert_host"
  done
fi

# ---- saved answers ---------------------------------------------------------------------------
step "Save the answers to $answers (readable by root only)."
# save_answers with_mail: a new mail account is written only once it has passed its check; until then the one an
# earlier run saved stays. So a mistyped one is never reused silently by the next run, and never replaces one that works.
save_answers() {
  local saved_text var value
  saved_text="$(
    printf '# Written by install-cherry-seed.sh. Root only. Rerun the installer to reuse these answers.\n'
    for key in NAME LOOK PURPOSE DOMAIN CONTACT_EMAIL EMAIL_FROM SMTP_URL HOME HOME_PDS_HOST HOME_ACCOUNTS_HOST HOME_NAME \
      AUTHORITY_EMAIL RECOVERY_DID APP_ID APP_PORT API_PORT SERVER_IP HOME_SETTINGS_FILE; do
      var="CHERRY_SEED_$key"
      value="${!var:-}"
      if [[ "$key" == SMTP_URL && "$1" != yes ]]; then value="$saved_smtp"; fi
      [[ -n "$value" ]] || continue
      if $dry_run && [[ "$key" == SMTP_URL ]]; then printf '%s=%s\n' "$var" "$redacted_smtp"; else printf '%s=%q\n' "$var" "$value"; fi
    done
  )"
  put_file "$answers" 0600 root:root "$saved_text"
}
if $skip_smtp; then save_answers yes; else save_answers no; fi

# ---- the base tools, then the checks that need nothing else -------------------------------------
step 'Install the base tools (Python 3, curl, OpenSSL) through install-prerequisites.sh.'
run bash "$self_host/install-prerequisites.sh" --base-only

check_dns() {
  local ip="${CHERRY_SEED_SERVER_IP:-}" host problems=0
  $skip_dns && return 0
  [[ -n "$ip" ]] || ip="$(curl --silent --fail --max-time 6 https://api.ipify.org || true)"
  [[ "$ip" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || die 'Cannot detect this server'"'"'s public address; give --server-ip.' 2
  for host in "$CHERRY_SEED_DOMAIN" "api.$CHERRY_SEED_DOMAIN"; do
    if ! getent ahostsv4 "$host" | awk '{print $1}' | grep -qxF "$ip"; then
      echo "MISSING: $host must have a DNS A record pointing to $ip." >&2; problems=1
    fi
  done
  return "$problems"
}
check_mail() {
  $skip_smtp && return 0
  ODP_SMTP_URL="$CHERRY_SEED_SMTP_URL" python3 "$self_host/home-preflight.py" --pds-host "$CHERRY_SEED_DOMAIN" \
    --accounts-host "api.$CHERRY_SEED_DOMAIN" --email-from "$CHERRY_SEED_EMAIL_FROM" --partners-file /dev/null \
    --skip-dns --skip-partners
}
# Until both checks pass: unattended, say which answer to change and where it is saved; at a terminal, ask again
# for the answer that failed (the same value would only fail again).
check_dns_and_mail() {
  local dns_ok mail_ok reply taken
  while :; do
    dns_ok=true mail_ok=true
    check_dns || dns_ok=false
    check_mail || mail_ok=false
    if $dns_ok && $mail_ok; then return 0; fi
    if ! $interactive; then
      $dns_ok || echo "The domain in use is $CHERRY_SEED_DOMAIN (saved as CHERRY_SEED_DOMAIN in $answers). Fix its DNS records, or give the right name with --domain." >&2
      $mail_ok || echo "The mail account was not accepted and was not saved. Give a corrected one with --smtp-url-file <file> (or CHERRY_SEED_SMTP_URL); it replaces the one in $answers." >&2
      die 'Fix the items marked MISSING above, then run this installer again; your other answers are saved.'
    fi
    if ! $dns_ok; then
      read -r -p "Domain [$CHERRY_SEED_DOMAIN] (Enter keeps it: add the DNS records first; type a name to change it; Ctrl-C stops): " reply
      if [[ -n "$reply" ]]; then
        if [[ ! "$reply" =~ $domain_re ]]; then echo '  Use a full lower-case domain name.'
        elif taken="$(domain_taken "$reply")"; then echo "  $taken. Use another domain."
        else CHERRY_SEED_DOMAIN="$reply"; save_answers no; fi
      fi
    fi
    if ! $mail_ok; then
      echo 'The mail account was not accepted. Please enter it again.'
      ask_smtp "$CHERRY_SEED_SMTP_URL"
    fi
    resolvectl flush-caches >/dev/null 2>&1 || true
  done
}
step "Check that $CHERRY_SEED_DOMAIN and api.$CHERRY_SEED_DOMAIN point at this server and that the mail account signs in (before anything is installed)."
if $dry_run; then
  echo "    check: DNS A records of $CHERRY_SEED_DOMAIN and api.$CHERRY_SEED_DOMAIN equal this server's address"
  echo '    check: the SMTP account connects and signs in (no message is sent), using home-preflight.py --skip-dns --skip-partners'
else
  check_dns_and_mail
  save_answers yes
fi

# ---- everything this server lacks ---------------------------------------------------------------
step 'Install Docker, Node, Caddy and the other prerequisites through install-prerequisites.sh.'
run bash "$self_host/install-prerequisites.sh"

# ---- the instance: secrets and settings ---------------------------------------------------------
step "Create the instance's secrets in $instance_env if it does not exist (a second run keeps them), then set the public addresses, the mail account, the ports and the look."
lib=(node "$cherry/lib.mjs")
# The answers of this run reach the app too: init never touches an existing instance, production applies them.
production_args=(--domain "$CHERRY_SEED_DOMAIN" --email-from "$CHERRY_SEED_EMAIL_FROM" --support-email "$CHERRY_SEED_CONTACT_EMAIL" --name "$name" --app-id "$CHERRY_SEED_APP_ID"
  --app-port "$CHERRY_SEED_APP_PORT" --api-port "$CHERRY_SEED_API_PORT" --look "$CHERRY_SEED_LOOK")
if $no_email_confirm; then
  production_args+=(--no-email-confirm)
  echo "WARNING: --no-email-confirm is on: sign-ups to $CHERRY_SEED_DOMAIN are confirmed without mail, so anyone can sign up with any address. For testing only." >&2
fi
if $dry_run; then
  echo "    $ XDG_STATE_HOME=$(dirname "$state_root") node $cherry/lib.mjs init --name '$name' --app-id $CHERRY_SEED_APP_ID --port $CHERRY_SEED_APP_PORT --api-port $CHERRY_SEED_API_PORT --look $CHERRY_SEED_LOOK --with-home"
  echo "    $ ODP_SMTP_URL='$redacted_smtp' node $cherry/lib.mjs production $state ${production_args[*]}"
  echo "    file $instance_env (mode 600, owner root): database password, JWT secret, API keys, app signing key, feed and webhook tokens: <generated, never printed>"
else
  install -d -m 0700 "$state_root"
  XDG_STATE_HOME="$(dirname "$state_root")" "${lib[@]}" init --name "$name" --app-id "$CHERRY_SEED_APP_ID" \
    --port "$CHERRY_SEED_APP_PORT" --api-port "$CHERRY_SEED_API_PORT" --look "$CHERRY_SEED_LOOK" --with-home >/dev/null
  ODP_SMTP_URL="$CHERRY_SEED_SMTP_URL" "${lib[@]}" production "$state" "${production_args[@]}"
fi
step "Make the internal TLS files $state/tls (the gateway needs a certificate on its private port; the functions trust the system roots)."
if $dry_run; then
  echo '    $ openssl req -x509 ... (self-signed certificate for the private gateway port) and copy of the system CA bundle'
else
  # The gateway runs as a non-root user in its container and the folder is bind-mounted, so the
  # folder must be traversable (0755). It holds only the self-signed pair and the public CA bundle.
  install -d -m 0755 "$state/tls"
  chmod 0755 "$state/tls"
  if [[ ! -s "$state/tls/cert.pem" ]]; then
    openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=supabase.test \
      -addext 'subjectAltName=DNS:supabase.test' -keyout "$state/tls/key.pem" -out "$state/tls/cert.pem" >/dev/null 2>&1
    # The gateway runs as another user in its container; the files must be readable.
    chmod 644 "$state/tls/key.pem" "$state/tls/cert.pem"
  fi
  install -m 0644 /etc/ssl/certs/ca-certificates.crt "$state/tls/ca.pem"
fi

# ---- the home ---------------------------------------------------------------------------------
if [[ "$CHERRY_SEED_HOME" == existing ]]; then
  # The home keeps everything it has: name, contact, sender, mail account and authority come from its own saved
  # settings. Only its partners file changes, so the app is added to it.
  home_args=(--partners-file "$partners_file" --skip-partner-check)
  [[ "$home_settings_file" == "$home_settings_default" ]] || home_args+=("$home_settings_file")
else
  home_args=(--pds-host "$CHERRY_SEED_HOME_PDS_HOST" --accounts-host "$CHERRY_SEED_HOME_ACCOUNTS_HOST"
    --home-name "$CHERRY_SEED_HOME_NAME" --contact-email "$CHERRY_SEED_CONTACT_EMAIL" --email-from "$CHERRY_SEED_EMAIL_FROM"
    --authority-email "$CHERRY_SEED_AUTHORITY_EMAIL" --partners-file "$partners_file" --skip-partner-check)
  [[ -f "$home_config/admission.env" ]] || home_args+=(--home-app-id "$CHERRY_SEED_APP_ID")
  [[ -z "${CHERRY_SEED_RECOVERY_DID:-}" ]] || home_args+=(--recovery-did "$CHERRY_SEED_RECOVERY_DID")
  $print_key_once && home_args+=(--print-recovery-key-once)
fi
[[ -z "${CHERRY_SEED_SERVER_IP:-}" ]] || home_args+=(--server-ip "$CHERRY_SEED_SERVER_IP")
$non_interactive && home_args+=(--non-interactive)
$skip_dns && home_args+=(--skip-dns-check)
$skip_smtp && home_args+=(--skip-smtp-check)

# The apps the home already has: from the partners file its saved settings name, which is where an operator takes an
# app out, else from the copy the account service runs on. Any other file that lies at the default path may be old
# and hold an app that was taken out, so it counts only on a server without a home.
partner_base="$home_data/admission/partners.json"
if [[ -n "$saved_partners" && -f "$saved_partners" ]]; then partner_base="$saved_partners"
elif [[ ! -f "$partner_base" && -f "$partners_file" ]]; then partner_base="$partners_file"; fi
step "Register the app at the home: its entry (the supabase-adult adapter, keys and webhook) joins the apps the home already has, in $partners_file."
if $dry_run; then
  echo "    $ node $cherry/lib.mjs partner $state $partners_file $partner_base   (the entry holds the API keys: <generated, never printed>)"
  echo "    file $partners_file (mode 600, owner root): { \"$CHERRY_SEED_APP_ID\": { \"type\": \"supabase-adult\", \"url\": \"https://api.$CHERRY_SEED_DOMAIN\", \"publicKey\": \"<secret>\", \"serviceKey\": \"<secret>\", ... } } plus every app already at the home"
  echo "    file $feed_token_file (mode 600, owner root): <the app's feed token, from $instance_env>"
else
  # Only a folder that is missing is made: setting the mode of one that exists would take away the access the home's
  # services have to $home_config, and change a folder of the operator's.
  for directory in "$home_config" "$(dirname "$partners_file")"; do
    [[ -d "$directory" ]] || install -d -m 0700 "$directory"
  done
  "${lib[@]}" partner "$state" "$partners_file" "$partner_base"
  feed_token="$(sed -n "s/^CS_FEED_TOKEN='\(.*\)'$/\1/p" "$instance_env")"
  if [[ -f "$feed_token_file" ]]; then
    [[ "$(cat "$feed_token_file")" == "$feed_token" ]] || die "The home already holds a different feed token for $CHERRY_SEED_APP_ID ($feed_token_file); choose another --app-id."
  else
    ( umask 077; printf '%s\n' "$feed_token" >"$feed_token_file" )
  fi
fi
unset feed_token

if [[ "$CHERRY_SEED_HOME" == local ]]; then step 'Install the home on this server through install-home.sh.'
else step "Update the home already on this server through install-home.sh (it keeps its secrets and data)."; fi
if $dry_run; then
  if [[ "$CHERRY_SEED_HOME" == existing ]]; then printf '    $ bash %q' "$self_host/install-home.sh"
  else printf '    $ ODP_SMTP_URL=%q bash %q' '<secret>' "$self_host/install-home.sh"; fi
  printf ' %q' "${home_args[@]}"; printf '\n'
elif [[ "$CHERRY_SEED_HOME" == existing ]]; then
  # No answer of this run reaches the home: whatever ODP_* variables this shell has are not its answers.
  env -u ODP_SMTP_URL -u ODP_HOME_NAME -u ODP_CONTACT_EMAIL -u ODP_EMAIL_FROM -u ODP_AUTHORITY_EMAIL -u ODP_PDS_HOST \
    -u ODP_ACCOUNTS_HOST -u ODP_PARTNERS_FILE -u ODP_HOME_APP_ID bash "$self_host/install-home.sh" "${home_args[@]}"
else
  ODP_SMTP_URL="$CHERRY_SEED_SMTP_URL" bash "$self_host/install-home.sh" "${home_args[@]}"
fi
# The home has moved to its own partners file; the app's older copy of it is no longer read by anything.
$dry_run || rm -f "$old_partners_file"

step "Give the app the home's address, its admission Space ($home_config/space.json) and the key that lifts its sign-in limits."
home_settings_args=(--home-name "$CHERRY_SEED_HOME_NAME" --home-pds-host "$CHERRY_SEED_HOME_PDS_HOST"
  --home-accounts-host "$CHERRY_SEED_HOME_ACCOUNTS_HOST")
if $dry_run; then
  printf "    $ ODP_SMTP_URL=%q ODP_HOME_RATE_LIMIT_KEY='<from pds.env>' node %q production %q" "$redacted_smtp" "$cherry/lib.mjs" "$state"
  printf ' %q' "${production_args[@]}" "${home_settings_args[@]}" --space-uri '<Space URI from space.json>'
  printf '\n'
else
  space_uri="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["spaceUri"])' "$home_config/space.json")"
  # The app signs in for its members from this server, so it needs the key that lifts the home's sign-in limits.
  rate_limit_key="$(pds_rate_limit_key "$home_config/pds.env")"
  ODP_SMTP_URL="$CHERRY_SEED_SMTP_URL" ODP_HOME_RATE_LIMIT_KEY="$rate_limit_key" \
    "${lib[@]}" production "$state" "${production_args[@]}" "${home_settings_args[@]}" --space-uri "$space_uri"
fi

# ---- the service ------------------------------------------------------------------------------
# The app image is built from the exported app and the files beside it (deploy/cherry-seed/app-image).
if trees="$(git -C "$source_dir" rev-parse HEAD:apps/cherry-seed HEAD:deploy/cherry-seed/app-image 2>/dev/null)"; then
  image_tag="$(sha1sum <<< "$trees" | cut -c1-12)"
else
  image_tag=local
fi
compose_args="--progress quiet --project-name cherry-seed-$slug --file $cherry/compose.yaml --file $cherry/compose.production.yaml --env-file $instance_env"
step "Build the images (the first run takes minutes) and write $unit so the instance starts on boot."
run env CS_STATE_DIR="$state" CS_APP_IMAGE_TAG="$image_tag" docker compose $compose_args build
# A percent sign in a name would be read by systemd as the start of a specifier.
unit_text="[Unit]
Description=Cherry Seed (${name//%/%%})
Requires=docker.service
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
WorkingDirectory=$cherry
Environment=CS_STATE_DIR=$state
Environment=CS_APP_IMAGE_TAG=$image_tag
ExecStart=/usr/bin/docker compose $compose_args up --detach --wait --wait-timeout 600
ExecStop=/usr/bin/docker compose $compose_args stop
TimeoutStartSec=900

[Install]
WantedBy=multi-user.target"
put_file "/etc/systemd/system/$unit" 0644 root:root "$unit_text"
run systemctl daemon-reload
run systemctl enable "$unit"
step 'Start (or update) the instance; its data lives in Docker volumes and stays.'
run systemctl restart "$unit"

# ---- the nightly snapshot ---------------------------------------------------------------------
# The home's backup covers the home only. The app's data (database, uploaded files, and the secrets that open
# them) is copied beside it every night at 03:00 UTC, so that the home's backup at 03:15, and with it the
# encrypted off-host copy, holds it too. A failed or stale snapshot is mailed like any other failed check.
step "Snapshot the app's data every night (03:00 UTC, before the home's backup at 03:15) into $apps_backup_dir/$slug, and check four times a day that the snapshot is recent."
run install -d -m 0755 "$(dirname "$backup_script")"
run install -m 0755 "$self_host/cherry-seed-app-backup.sh" "$backup_script"
for file in 'cherry-seed-backup@.service' 'cherry-seed-backup@.timer' 'cherry-seed-backup-check@.service' 'cherry-seed-backup-check@.timer'; do
  run install -m 0644 "$self_host/systemd/$file" "/etc/systemd/system/$file"
done
run systemctl daemon-reload
run systemctl enable --now "cherry-seed-backup@$slug.timer" "cherry-seed-backup-check@$slug.timer"
first_snapshot_failed=false
if $dry_run; then
  echo "    $ systemctl start cherry-seed-backup@$slug.service   (the first snapshot, now)"
elif ! systemctl start "cherry-seed-backup@$slug.service"; then
  first_snapshot_failed=true
fi

# ---- HTTPS ------------------------------------------------------------------------------------
caddyfile="$home_config/Caddyfile"
site_text="$CHERRY_SEED_DOMAIN {
  reverse_proxy 127.0.0.1:$CHERRY_SEED_APP_PORT
}

api.$CHERRY_SEED_DOMAIN {
  reverse_proxy 127.0.0.1:$CHERRY_SEED_API_PORT
}"
step "Put Caddy in front: write these two sites to $site_file (the home's Caddyfile imports every file in that directory, and install-home.sh keeps the import) and restart odp-caddy.service. Certificates come from Let's Encrypt on the first visit."
if $dry_run; then
  put_file "$site_file" 0644 root:root "$site_text"
  echo "    $ caddy validate --config $caddyfile --adapter caddyfile"
  echo '    $ systemctl restart odp-caddy.service'
else
  # A site Caddy refuses would keep the home and every other app offline from the next restart on, so when the check
  # fails the file goes back to what it was. The copy's name does not end in .caddy: Caddy never reads it.
  site_before="$site_file.before"
  rm -f "$site_before"
  [[ ! -f "$site_file" ]] || cp -p "$site_file" "$site_before"
  put_file "$site_file" 0644 root:root "$site_text"
  if ! caddy_answer="$("$(command -v caddy)" validate --config "$caddyfile" --adapter caddyfile 2>&1)"; then
    if [[ -f "$site_before" ]]; then mv "$site_before" "$site_file"; else rm -f "$site_file"; fi
    tail -n 5 <<<"$caddy_answer" >&2
    die "Caddy does not accept its configuration with the site of this app; the reason is above. $site_file was put back as it was and the proxy was not restarted, so the home and the other apps answer as before. Correct what Caddy names, then run this installer again."
  fi
  rm -f "$site_before"
  systemctl restart odp-caddy.service
  systemctl is-active --quiet odp-caddy.service
fi

# ---- the end of the run -----------------------------------------------------------------------
if $dry_run; then
  echo
  echo 'Dry run finished: nothing was changed.'
  exit 0
fi
echo
echo "Cherry Seed \"$name\" is installed."
# Caddy was restarted a moment ago, and a new name gets its certificate on the first request: ask a few times before saying no.
if curl --silent --fail --max-time 10 --retry 8 --retry-delay 2 --retry-max-time 40 --retry-all-errors "https://$CHERRY_SEED_DOMAIN" >/dev/null 2>&1; then
  echo "  https://$CHERRY_SEED_DOMAIN answers with a valid certificate"
else
  echo "  https://$CHERRY_SEED_DOMAIN does not answer yet. Caddy requests the certificate on the first visit; this needs the"
  echo '  DNS records to point here and ports 80 and 443 open to the internet.'
fi
echo
echo "Next step: open https://$CHERRY_SEED_DOMAIN and sign up."
echo "Secrets are in $instance_env and $answers (root only); data is in the Docker volumes of project cherry-seed-$slug."
if $first_snapshot_failed; then
  echo "WARNING: the first snapshot of the app's data failed, so it is not in the home's backup yet. See: journalctl -u cherry-seed-backup@$slug.service" >&2
else
  echo "The app's data is snapshotted every night into $apps_backup_dir/$slug and goes into the home's backup. Restore: README.md, section Cherry Seed."
fi
