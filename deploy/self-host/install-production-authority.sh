#!/usr/bin/env bash
set -Eeuo pipefail

# Run from a reviewed ODP repository checkout on the AX41 after install.sh.
# Secrets remain in root-only /etc/open-dating-protocol files, never in Git.
SOURCE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
CONFIG=/etc/open-dating-protocol
PDS=/opt/open-dating-protocol-pds
APP=/opt/open-dating-protocol-admission
DATA=/var/lib/open-dating-protocol
[[ "${EUID:-$(id -u)}" -eq 0 ]] || { echo 'Run as root.' >&2; exit 1; }
for command in docker npm node python3 systemctl setfacl curl; do
  command -v "$command" >/dev/null || { echo "Missing $command" >&2; exit 1; }
done
# The PDS is recreated below with the new Compose file, which reads pds.env raw: check before anything is changed.
source "$SOURCE/deploy/self-host/compose-version.sh"
source "$SOURCE/deploy/self-host/pds-user.sh"
source "$SOURCE/deploy/self-host/pds-rate-limits.sh"
source "$SOURCE/deploy/self-host/service-packages.sh"
require_recent_compose
for file in pds.env deploy.env authority.env admission.env resend-send-key; do
  [[ -f "$CONFIG/$file" ]] || { echo "Missing $CONFIG/$file" >&2; exit 1; }
  [[ "$(stat -c %a "$CONFIG/$file")" == 600 ]] || { echo "$file must be mode 600" >&2; exit 1; }
done
[[ -f "$PDS/compose.yaml" && -d "$DATA/pds" ]] || { echo 'Install the PDS first.' >&2; exit 1; }
pds_refuse_alpha_data "$DATA/pds"
# The new Compose file runs the server as the locked account odp-pds (PDS_RUN_AS in deploy.env). Move the data to
# that account first, under the backup's lock, so the backup cannot start the server while the data changes owner
# and the Compose file changes; the lock is let go after the server is recreated below.
pds_take_lock
pds_ensure_run_as "$CONFIG/deploy.env" "$DATA/pds"
install -m 0644 "$SOURCE/deploy/self-host/compose.yaml" "$PDS/compose.yaml"

python3 - "$CONFIG/pds.env" "$CONFIG/resend-send-key" <<'PY'
from pathlib import Path
import sys
path, key_path = map(Path, sys.argv[1:])
lines = path.read_text().splitlines()
settings = dict(line.split('=', 1) for line in lines if '=' in line)
if settings.get('PDS_HOSTNAME') != 'pds.opendatingprotocol.com':
    raise SystemExit('This authority installer is only for pds.opendatingprotocol.com')
key = key_path.read_text().strip()
if not key.startswith('re_') or len(key) < 20:
    raise SystemExit('Invalid scoped Resend key')
desired = {
    'PDS_BLOB_UPLOAD_LIMIT': '16777216',
    'PDS_EMAIL_SMTP_URL': f'smtps://resend:{key}@smtp.resend.com:465/',
    'PDS_EMAIL_FROM_ADDRESS': 'no-reply@mail.opendatingprotocol.com',
    'PDS_SERVICE_NAME': 'Open Dating Protocol',
    'PDS_HOME_URL': 'https://opendatingprotocol.com',
    'PDS_LOGO_URL': 'https://accounts.opendatingprotocol.com/logo.svg',
    'PDS_SUPPORT_URL': 'mailto:support@opendatingprotocol.com',
    'PDS_EMAIL_DISABLE_CONFIRMATION_LINK': 'true',
}
for name, value in desired.items():
    lines = [line for line in lines if not line.startswith(name + '=')]
    lines.append(name + '=' + value)
path.write_text('\n'.join(lines) + '\n')
path.chmod(0o600)
PY
pds_ensure_rate_limits "$CONFIG/pds.env" announce

install -m 0755 "$SOURCE/deploy/self-host/backup.sh" "$PDS/backup.sh"
install -m 0755 "$SOURCE/deploy/self-host/verify-backup.sh" "$PDS/verify-backup.sh"
install -m 0755 "$SOURCE/deploy/self-host/health.sh" "$PDS/health.sh"
install -m 0755 "$SOURCE/deploy/self-host/spaces-migration-status.py" "$PDS/spaces-migration-status.py"
install -m 0755 "$SOURCE/deploy/self-host/tls-ask.py" "$PDS/tls-ask.py"
install -m 0755 "$SOURCE/deploy/self-host/odp-alert.py" "$PDS/odp-alert.py"
# One mail path for every failing check: odp-alert@.service, named by OnFailure= in each unit.
for unit in odp-alert@.service odp-pds-health.service odp-pds-backup.service; do
  install -m 0644 "$SOURCE/deploy/self-host/systemd/$unit" /etc/systemd/system/
done
systemctl daemon-reload
systemctl cat odp-pds-tls-ask.service >/dev/null 2>&1 || {
  echo 'The TLS permission unit is absent; run deploy/self-host/install.sh --resume first.' >&2; exit 1;
}
systemctl restart odp-pds-tls-ask.service
if [[ -f "$CONFIG/offsite-backup.env" ]]; then
  install -m 0755 "$SOURCE/deploy/self-host/offsite-send.sh" "$PDS/offsite-send.sh"
  install -m 0644 "$SOURCE/deploy/self-host/systemd/odp-pds-offsite.service" /etc/systemd/system/
  install -m 0644 "$SOURCE/deploy/self-host/systemd/odp-pds-offsite.timer" /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now odp-pds-offsite.timer >/dev/null
fi
docker compose --env-file "$CONFIG/deploy.env" -f "$PDS/compose.yaml" up --detach --force-recreate --no-deps pds >/dev/null
pds_release_lock
for _ in {1..60}; do
  if curl --silent --fail --max-time 2 http://127.0.0.1:31338/xrpc/_health >/dev/null; then break; fi
  sleep 1
done
curl --silent --show-error --fail http://127.0.0.1:31338/xrpc/_health >/dev/null
ODP_PUBLISH_CANONICAL_LEXICONS=1 bash "$SOURCE/deploy/self-host/install-authority.sh"

install -d -m 0755 "$APP"
install_service_packages "$SOURCE/deploy/authority-service" "$APP"
install -m 0644 "$SOURCE/deploy/authority-service/package.json" "$APP/package.json"
install -m 0644 "$SOURCE/deploy/authority-service/package-lock.json" "$APP/package-lock.json"
install -m 0644 "$SOURCE/deploy/authority-service/server.mjs" "$APP/server.mjs"
install -m 0644 "$SOURCE/deploy/authority-service/apps-config.mjs" "$APP/apps-config.mjs"
install -m 0644 "$SOURCE/deploy/authority-service/authority-session.mjs" "$APP/authority-session.mjs"
install -m 0644 "$SOURCE/deploy/authority-service/membership-store.mjs" "$APP/membership-store.mjs"
install -m 0644 "$SOURCE/deploy/authority-service/profile-directory.mjs" "$APP/profile-directory.mjs"
install -m 0644 "$SOURCE/deploy/authority-service/intimate-access.mjs" "$APP/intimate-access.mjs"
install -m 0644 "$SOURCE/deploy/authority-service/register-client.mjs" "$APP/register-client.mjs"
install -m 0644 "$SOURCE/deploy/authority-service/register-existing-client.mjs" "$APP/register-existing-client.mjs"
install -m 0750 "$SOURCE/deploy/authority-service/member-policy.mjs" "$APP/member-policy.mjs"
# The optional fictional example loader and its fixtures, for an operator to run by hand.
install -m 0750 "$SOURCE/deploy/authority-service/examples.mjs" "$APP/examples.mjs"
install -m 0644 "$SOURCE/fixtures/demo-profiles.json" "$APP/demo-profiles.json"
install -m 0644 "$SOURCE/fixtures/demo-clip.mp4" "$APP/demo-clip.mp4"
install -m 0755 "$SOURCE/deploy/authority-service/health.sh" "$APP/health.sh"
id odp-admission >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin odp-admission
# The backup stops the account service while it copies this folder, so it must not be started or written meanwhile.
pds_take_lock
install -d -m 0700 -o odp-admission -g odp-admission "$DATA/admission"
# After a restore the files carry the account number of the old server.
chown -hR odp-admission:odp-admission "$DATA/admission"
setfacl -m u:odp-admission:--x "$DATA"
if [[ -f "$CONFIG/partners.json" ]]; then
  [[ "$(stat -c %a "$CONFIG/partners.json")" == 600 ]] || { echo 'partners.json must be mode 600' >&2; exit 1; }
  install -m 0600 -o odp-admission -g odp-admission "$CONFIG/partners.json" "$DATA/admission/partners.json"
elif [[ -e "$DATA/admission/partners.json" ]]; then
  echo "A partners file is installed at the data folder but $CONFIG/partners.json is missing; restore it or remove the installed copy on purpose." >&2
  exit 1
fi
if [[ -f "$CONFIG/cherishly-feed-token" ]]; then
  install -m 0600 -o odp-admission -g odp-admission "$CONFIG/cherishly-feed-token" "$DATA/admission/cherishly-feed-token"
  runuser -u odp-admission -- node "$APP/register-existing-client.mjs" cherishly "$DATA/admission/admission.sqlite" "$DATA/admission/cherishly-feed-token"
fi
python3 - "$CONFIG" "$DATA/admission/partners.json" <<'PY'
from pathlib import Path
import json, sys
root = Path(sys.argv[1])
env = root / 'admission.env'
lines = env.read_text().splitlines()
values = dict(line.split('=', 1) for line in lines if '=' in line)
pds = dict(line.split('=', 1) for line in (root / 'pds.env').read_text().splitlines() if '=' in line)
space = json.loads((root / 'space.json').read_text())
required = ['ODP_SPACE_AUTHORITY_PASSWORD']
if not (root / 'partners.json').exists():
    required += ['ODP_CHERISHLY_SUPABASE_URL', 'ODP_CHERISHLY_SUPABASE_PUBLIC_KEY',
                 'ODP_CHERISHLY_SUPABASE_SERVICE_KEY']
if any(not values.get(name) for name in required):
    raise SystemExit('admission.env is missing a required partner setting')
desired = {'PDS_ADMIN_PASSWORD': pds['PDS_ADMIN_PASSWORD'],
           'ODP_SPACE_URI': space['spaceUri'], 'ODP_SPACE_AUTHORITY_DID': space['authorityDid'],
           'ODP_SPACE_AUTHORITY_HANDLE': space['authorityHandle'],
           'ODP_PUBLIC_PDS_URL': space['pdsUrl']}
if (root / 'partners.json').exists() and not values.get('ODP_PARTNERS_FILE'):
    desired['ODP_PARTNERS_FILE'] = sys.argv[2]
deploy = dict(line.split('=', 1) for line in (root / 'deploy.env').read_text().splitlines() if '=' in line)
desired['ODP_PDS_URL'] = 'http://127.0.0.1:' + deploy['PDS_LOCAL_PORT']
if (root / 'cherishly-webhook-token').exists():
    desired['ODP_CHERISHLY_WEBHOOK_URL'] = 'https://gojnbrpqnmzbatjoogvs.supabase.co/functions/v1/odp-bind'
    desired['ODP_CHERISHLY_WEBHOOK_TOKEN'] = (root / 'cherishly-webhook-token').read_text().strip()
for name, value in desired.items():
    lines = [line for line in lines if not line.startswith(name + '=')]
    lines.append(name + '=' + value)
env.write_text('\n'.join(lines) + '\n')
env.chmod(0o600)
PY
install -m 0644 "$SOURCE/deploy/authority-service/odp-authority-service.service" /etc/systemd/system/
install -m 0644 "$SOURCE/deploy/authority-service/odp-authority-health.service" /etc/systemd/system/
install -m 0644 "$SOURCE/deploy/authority-service/odp-authority-health.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now odp-authority-service.service odp-authority-health.timer >/dev/null
systemctl restart odp-authority-service.service
pds_release_lock
systemctl start odp-authority-health.service
install -m 0644 "$SOURCE/deploy/authority-service/accounts.opendatingprotocol.com.caddy" /etc/caddy/godspeed-addons/odp-accounts.caddy
# Godspeed's proxy reinstalls the dating site snippet from this persistent source
# on every start, through the godspeed-https-odp.conf drop-in. Refresh the source
# from this checkout before the restart below, or the restart puts the previous
# snippet back and the example did:web document route disappears: that is what a
# live restart did on 16 November 2026.
install -d -m 0755 "$PDS/integrations"
install -m 0755 "$SOURCE/deploy/self-host/integrations/godspeed-caddy-ask.py" \
  "$PDS/integrations/godspeed-caddy-ask.py"
install -m 0644 "$SOURCE/deploy/self-host/integrations/pds.opendatingprotocol.com.caddy" \
  "$PDS/integrations/pds.opendatingprotocol.com.caddy"
if systemctl cat godspeed-https.service >/dev/null 2>&1; then
  caddy_bin=/root/godspeed/.godspeed/integrated-runtime/runtime/caddy-2.11.4/caddy
  caddy_file=/root/godspeed/.godspeed/integrated-runtime/https/Caddyfile
  # The same command the drop-in runs, so what is validated is what a restart serves.
  python3 "$PDS/integrations/godspeed-caddy-ask.py"
  "$caddy_bin" validate --config "$caddy_file" --adapter caddyfile >/dev/null
  # The operator installed the drop-in by hand, so refresh it under the name it has here.
  for drop_in in /etc/systemd/system/godspeed-https.service.d/*.conf; do
    if grep -qsF godspeed-caddy-ask.py "$drop_in"; then
      install -m 0644 "$SOURCE/deploy/self-host/integrations/godspeed-https-odp.conf" "$drop_in"
    fi
  done
  systemctl daemon-reload
  systemctl restart godspeed-https.service
fi
curl --silent --show-error --fail http://127.0.0.1:31342/health >/dev/null
echo 'ODP authority, Lexicons, account service, feed, health timer and reverse proxy are installed.'
