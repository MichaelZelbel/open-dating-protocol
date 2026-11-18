#!/usr/bin/env bash
set -Eeuo pipefail

usage(){ echo 'Usage: sudo bash deploy/self-host/install-home.sh /root/odp-home.env'; }
if [[ "${1:-}" == '--help' ]]; then usage; exit 0; fi
[[ "${EUID:-$(id -u)}" -eq 0 && $# -eq 1 && -f "$1" ]] || { usage >&2; exit 2; }
home_config="$(realpath "$1")"
[[ "$(stat -c %u:%a "$home_config")" == 0:600 ]] || { echo 'Home config must be root-owned, mode 600.' >&2; exit 1; }
# The root-owned operator configuration is the explicit input.
# shellcheck disable=SC1090
source "$home_config"
: "${ODP_PDS_HOST:?}" "${ODP_ACCOUNTS_HOST:?}" "${ODP_CONTACT_EMAIL:?}" "${ODP_EMAIL_FROM:?}"
: "${ODP_SMTP_URL:?}" "${ODP_AUTHORITY_PASSWORD:?}" "${ODP_AUTHORITY_RECOVERY_DID:?}" "${ODP_PARTNERS_FILE:?}"
ODP_PDS_PORT="${ODP_PDS_PORT:-31338}"
ODP_AUTHORITY_EMAIL="${ODP_AUTHORITY_EMAIL:-$ODP_CONTACT_EMAIL}"
ODP_HOME_APP_ID="${ODP_HOME_APP_ID:-}"
ODP_HOME_NAME="${ODP_HOME_NAME:-Open Dating Protocol}"
export ODP_LAB_PLC_NETWORK ODP_LAB_PLC_HOST_URL
source_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
domain='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
email='^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$'
[[ "$ODP_PDS_HOST" =~ $domain && "$ODP_ACCOUNTS_HOST" =~ $domain && "$ODP_PDS_HOST" != "$ODP_ACCOUNTS_HOST" ]] || exit 2
[[ "$ODP_CONTACT_EMAIL" =~ $email && "$ODP_AUTHORITY_EMAIL" =~ $email && "$ODP_EMAIL_FROM" =~ $email ]] || exit 2
[[ "$ODP_SMTP_URL" =~ ^smtps?:// && ${#ODP_AUTHORITY_PASSWORD} -ge 32 && "$ODP_AUTHORITY_PASSWORD" != replace-with* ]] || exit 2
[[ "$ODP_AUTHORITY_RECOVERY_DID" =~ ^did:key:z[A-Za-z0-9]{20,}$ ]] || { echo 'Use a real public did:key recovery DID.' >&2; exit 2; }
[[ ${#ODP_HOME_NAME} -le 80 && "$ODP_HOME_NAME" != *[[:cntrl:]]* ]] || {
  echo 'Use a short, single-line name for the home.' >&2; exit 2;
}
bash "$source_dir/deploy/self-host/check-home-port.sh" "$ODP_PDS_PORT"
if [[ -n "${ODP_LAB_PLC_NETWORK:-}" || -n "${ODP_LAB_PLC_HOST_URL:-}" ]]; then
  [[ "${ODP_LAB_PLC_NETWORK:-}" == 'odp-spaces-alpha-safe-net' &&
     "${ODP_LAB_PLC_HOST_URL:-}" =~ ^http://127\.0\.0\.1:[0-9]+$ &&
     "$(docker network inspect --format '{{.Internal}}' odp-spaces-alpha-safe-net 2>/dev/null)" == true ]] || {
    echo 'Private PLC test hook requires the isolated ODP lab network and loopback PLC bridge.' >&2; exit 2;
  }
fi
[[ -f "$ODP_PARTNERS_FILE" && "$(stat -c %u:%a "$ODP_PARTNERS_FILE")" == 0:600 ]] || { echo 'Partners JSON must be root-owned, mode 600.' >&2; exit 1; }
config=/etc/open-dating-protocol
pds=/opt/open-dating-protocol-pds
app=/opt/open-dating-protocol-admission
data=/var/lib/open-dating-protocol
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
for command in docker npm node caddy python3 systemctl curl setfacl useradd; do
  command -v "$command" >/dev/null || { echo "Missing $command" >&2; exit 1; }
done
[[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 24 ]] || { echo 'Node 24 or newer is required.' >&2; exit 1; }
if [[ -n "$current_home_app" && "$current_home_app" != "$ODP_HOME_APP_ID" ]]; then
  echo 'Existing home app differs; changing it requires reconciling profile sharing policies.' >&2; exit 1
fi
if [[ -f "$config/authority.env" ]]; then
  [[ "$(sed -n 's/^ODP_SPACE_AUTHORITY_PASSWORD=//p' "$config/authority.env")" == "$ODP_AUTHORITY_PASSWORD" &&
     "$(sed -n 's/^ODP_SPACE_AUTHORITY_RECOVERY_DID=//p' "$config/authority.env")" == "$ODP_AUTHORITY_RECOVERY_DID" ]] || {
    echo 'Existing authority credentials differ; use the explicit recovery/rotation procedure.' >&2; exit 1;
  }
fi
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
if [[ -f "$config/pds.env" ]]; then
  [[ "$(sed -n 's/^PDS_HOSTNAME=//p' "$config/pds.env")" == "$ODP_PDS_HOST" ]] || { echo 'Existing PDS hostname differs.' >&2; exit 1; }
  [[ "$(sed -n 's/^PDS_LOCAL_PORT=//p' "$config/deploy.env")" == "$ODP_PDS_PORT" ]] || { echo 'Existing PDS local port differs.' >&2; exit 1; }
  bash "$source_dir/deploy/self-host/install.sh" --resume
else
  bash "$source_dir/deploy/self-host/install.sh" --hostname "$ODP_PDS_HOST" --contact "$ODP_CONTACT_EMAIL" --port "$ODP_PDS_PORT"
fi
export ODP_PDS_HOST ODP_ACCOUNTS_HOST ODP_CONTACT_EMAIL ODP_EMAIL_FROM ODP_SMTP_URL
export ODP_AUTHORITY_PASSWORD ODP_AUTHORITY_RECOVERY_DID ODP_AUTHORITY_EMAIL
export ODP_HOME_APP_ID ODP_HOME_NAME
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

install -d -m 0755 "$app"
for file in package.json package-lock.json server.mjs membership-store.mjs profile-directory.mjs intimate-access.mjs register-client.mjs register-existing-client.mjs; do
  install -m 0644 "$source_dir/deploy/authority-service/$file" "$app/$file"
done
install -m 0750 "$source_dir/deploy/authority-service/member-policy.mjs" "$app/member-policy.mjs"
# The optional fictional example loader and its fixtures, for an operator to run by hand.
install -m 0750 "$source_dir/deploy/authority-service/examples.mjs" "$app/examples.mjs"
install -m 0644 "$source_dir/fixtures/demo-profiles.json" "$app/demo-profiles.json"
install -m 0644 "$source_dir/fixtures/demo-clip.mp4" "$app/demo-clip.mp4"
install -m 0755 "$source_dir/deploy/self-host/authority-health-generic.sh" "$app/health.sh"
(cd "$app" && npm ci --omit=dev --ignore-scripts --silent)
id odp-admission >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin odp-admission
install -d -m 0700 -o odp-admission -g odp-admission "$data/admission"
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
