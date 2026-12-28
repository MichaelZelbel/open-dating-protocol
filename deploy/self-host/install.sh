#!/usr/bin/env bash
set -Eeuo pipefail

BASE='/opt/open-dating-protocol-pds'
CONFIG='/etc/open-dating-protocol'
DATA='/var/lib/open-dating-protocol/pds'
DATA_PARENT='/var/lib/open-dating-protocol'
BACKUPS='/var/backups/open-dating-protocol'
SOURCE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=compose-version.sh
source "$SOURCE/compose-version.sh"
# shellcheck source=pds-user.sh
source "$SOURCE/pds-user.sh"
# shellcheck source=pds-rate-limits.sh
source "$SOURCE/pds-rate-limits.sh"
hostname=''
contact=''
port='31338'
resume='false'
initializing='false'
configured='false'
# What this run creates in a first install, so a failed run removes only that (see cleanup_incomplete).
created_paths=()
config_existed='false'
config_mode=''

usage() {
  cat <<'EOF'
Install a persistent Open Dating Protocol PDS on a Linux server with Docker.

Usage: sudo bash deploy/self-host/install.sh --hostname pds.example.org --contact admin@example.org [--port 31338]
       sudo bash deploy/self-host/install.sh --resume

The PDS uses the pinned Spaces public beta image and binds to localhost.
It does not change DNS, Caddy, or ports 80/443.
Use --resume after a failed first start; it reuses the existing secrets.
EOF
}

cleanup_incomplete() {
  local result=$?
  if [[ "$result" -ne 0 && "$initializing" == 'true' && "$configured" == 'false' ]]; then
    # Only what this run created: those paths were absent in preflight and no container was started. A
    # configuration folder that was already there (it may hold partner feed tokens written before the home)
    # stays, with every file it held; only the three files this run wrote into it go.
    if ((${#created_paths[@]})); then
      rm -rf -- "${created_paths[@]}"
    fi
    if [[ "$config_existed" == 'true' ]]; then
      rm -f -- "$CONFIG/deploy.env" "$CONFIG/pds.env" "$CONFIG/pds-hostname"
      [[ -z "$config_mode" ]] || chmod "$config_mode" "$CONFIG" 2>/dev/null || true
    fi
  fi
}
trap cleanup_incomplete EXIT

while (($#)); do
  case "$1" in
    --hostname) [[ $# -ge 2 ]] || { usage >&2; exit 2; }; hostname="$2"; shift 2 ;;
    --contact) [[ $# -ge 2 ]] || { usage >&2; exit 2; }; contact="$2"; shift 2 ;;
    --port) [[ $# -ge 2 ]] || { usage >&2; exit 2; }; port="$2"; shift 2 ;;
    --resume) [[ $# -eq 1 ]] || { usage >&2; exit 2; }; resume='true'; shift ;;
    --help|-h) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done

[[ "${EUID:-$(id -u)}" -eq 0 ]] || { echo 'Run this installer with sudo.' >&2; exit 1; }
[[ "$(uname -s)" == 'Linux' ]] || { echo 'Linux is required.' >&2; exit 1; }
for command in docker openssl systemctl python3 tar flock curl sha256sum setfacl useradd; do
  command -v "$command" >/dev/null 2>&1 || { printf 'Missing required command: %s\n' "$command" >&2; exit 1; }
done
docker info >/dev/null 2>&1 || { echo 'Docker is not running.' >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo 'The Docker Compose plugin is required.' >&2; exit 1; }
require_recent_compose
if [[ "$resume" == 'true' ]]; then
  if [[ ! -f "$BASE/compose.yaml" || ! -f "$CONFIG/deploy.env" || ! -f "$CONFIG/pds.env" || ! -d "$DATA" ]]; then
    echo 'No complete first-install configuration exists to resume.' >&2
    exit 1
  fi
  # A home installed before the Spaces beta still has the alpha image and the old compose file: bring both
  # up to the beta, and make sure the background Spaces migration is switched on (an existing value is kept).
  echo 'Building the patched Spaces beta PDS image.'
  IMAGE="$(bash "$SOURCE/../pds-patched/build.sh")"
  # The server runs as the locked account odp-pds. The lock keeps the backup from starting the server while its
  # data changes owner and the Compose file changes; it is let go once the container is up again below.
  pds_take_lock
  pds_ensure_run_as "$CONFIG/deploy.env" "$DATA"
  install -m 0644 "$SOURCE/compose.yaml" "$BASE/compose.yaml"
  if grep -q '^PDS_IMAGE=' "$CONFIG/deploy.env"; then
    sed -i "s|^PDS_IMAGE=.*|PDS_IMAGE=$IMAGE|" "$CONFIG/deploy.env"
  else
    printf 'PDS_IMAGE=%s
' "$IMAGE" >>"$CONFIG/deploy.env"
  fi
  # An operator's last line may lack its newline; do not glue the next setting onto it.
  [[ -z "$(tail -c 1 "$CONFIG/pds.env")" ]] || printf '\n' >>"$CONFIG/pds.env"
  grep -q '^PDS_SPACES_MIGRATION=' "$CONFIG/pds.env" || printf 'PDS_SPACES_MIGRATION=enabled
' >>"$CONFIG/pds.env"
  pds_ensure_rate_limits "$CONFIG/pds.env" announce
else
  [[ "$hostname" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] || { echo 'Use a full domain name for --hostname.' >&2; exit 2; }
  [[ "$contact" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || { echo 'Use an email address for --contact.' >&2; exit 2; }
  if [[ ! "$port" =~ ^[0-9]+$ ]] || (( 10#$port < 1024 || 10#$port > 65535 || 10#$port == 31340 )); then
    echo 'Choose a local port from 1024 to 65535, other than the TLS check port 31340.' >&2
    exit 2
  fi
# A config directory holding only partner feed tokens (install-cherry-seed.sh writes one before the home
# exists) is not an installation; anything else in it is.
config_in_use=false
if [[ -e "$CONFIG" ]]; then
  if [[ -d "$CONFIG" && ! -L "$CONFIG" ]] && [[ -z "$(find "$CONFIG" -mindepth 1 -maxdepth 1 ! -name 'partner-*-feed-token' -print -quit)" ]]; then
    :
  else
    config_in_use=true
  fi
fi
if [[ -e "$BASE" || "$config_in_use" == true || -e "$DATA_PARENT" || -e "$BACKUPS" ]]; then
  echo 'An Open Dating Protocol PDS installation already exists. This installer will not overwrite it.' >&2
  exit 1
fi
if docker inspect odp-pds >/dev/null 2>&1; then
  echo 'A Docker container named odp-pds already exists.' >&2
  exit 1
fi
if ! python3 - "$port" <<'PY'
import socket, sys
with socket.socket() as sock:
    sock.bind(('127.0.0.1', int(sys.argv[1])))
PY
then
  echo 'The chosen localhost port is already in use.' >&2
  exit 1
fi
if ! python3 - <<'PY'
import socket
with socket.socket() as sock:
    sock.bind(('127.0.0.1', 31340))
PY
then
  echo 'The TLS check port 31340 is already in use.' >&2
  exit 1
fi

echo 'Building the patched Spaces beta PDS image.'
IMAGE="$(bash "$SOURCE/../pds-patched/build.sh")"
initializing='true'
for path in "$BASE" "$CONFIG" "$DATA_PARENT" "$BACKUPS"; do
  [[ -e "$path" ]] || created_paths+=("$path")
done
if [[ -d "$CONFIG" ]]; then
  config_existed='true'
  config_mode="$(stat -c %a "$CONFIG")"
fi
install -d -m 0755 "$BASE"
install -d -m 0700 "$CONFIG" "$BACKUPS"
install -d -m 0700 "$DATA_PARENT"
install -d -m 0700 "$DATA"
install -m 0644 "$SOURCE/compose.yaml" "$BASE/compose.yaml"
cat >"$CONFIG/deploy.env" <<EOF
PDS_IMAGE=$IMAGE
PDS_ENV_FILE=$CONFIG/pds.env
PDS_DATA_DIR=$DATA
PDS_LOCAL_PORT=$port
EOF
chmod 0600 "$CONFIG/deploy.env"
# The server runs as the locked account odp-pds (its numbers go into deploy.env as PDS_RUN_AS), never as a
# login account. The lock is let go once the container is up below.
pds_take_lock
pds_ensure_run_as "$CONFIG/deploy.env" "$DATA"
cat >"$CONFIG/pds.env" <<EOF
PDS_HOSTNAME=$hostname
PDS_SERVICE_NAME=$hostname
PDS_HOME_URL=https://$hostname
PDS_SUPPORT_URL=mailto:$contact
PDS_EMAIL_DISABLE_CONFIRMATION_LINK=true
PDS_PORT=3000
PDS_DATA_DIRECTORY=/pds
PDS_BLOBSTORE_DISK_LOCATION=/pds/blocks
PDS_BLOB_UPLOAD_LIMIT=16777216
# The beta PDS prepares every account for Spaces in the background (an encryption key published to the
# account's DID document). enabled runs it, disabled pauses it, complete stops it once every account is done.
PDS_SPACES_MIGRATION=enabled
PDS_JWT_SECRET=$(openssl rand -hex 32)
PDS_ADMIN_PASSWORD=$(openssl rand -hex 32)
PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX=$(openssl rand -hex 32)
PDS_CONTACT_EMAIL_ADDRESS=$contact
PDS_INVITE_REQUIRED=true
PDS_DID_PLC_URL=https://plc.directory
PDS_CRAWLERS=https://bsky.network
PDS_EMAIL_SMTP_URL=
PDS_EMAIL_FROM_ADDRESS=
EOF
chmod 0600 "$CONFIG/pds.env"
pds_ensure_rate_limits "$CONFIG/pds.env"
configured='true'
fi

install -m 0755 "$SOURCE/health.sh" "$BASE/health.sh"
install -m 0755 "$SOURCE/spaces-migration-status.py" "$BASE/spaces-migration-status.py"
install -m 0755 "$SOURCE/backup.sh" "$BASE/backup.sh"
install -m 0755 "$SOURCE/verify-backup.sh" "$BASE/verify-backup.sh"
install -m 0755 "$SOURCE/tls-ask.py" "$BASE/tls-ask.py"
install -m 0755 "$SOURCE/odp-alert.py" "$BASE/odp-alert.py"
docker compose --env-file "$CONFIG/deploy.env" -f "$BASE/compose.yaml" config --quiet
docker compose --env-file "$CONFIG/deploy.env" -f "$BASE/compose.yaml" up --detach
# The server is up again, so the backup and the health checks may take the lock.
pds_release_lock
if [[ "$resume" == 'true' ]]; then
  hostname="$(sed -n 's/^PDS_HOSTNAME=//p' "$CONFIG/pds.env")"
fi
printf '%s\n' "$hostname" >"$CONFIG/pds-hostname"
chmod 0644 "$CONFIG/pds-hostname"
id odp-tls-ask >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin odp-tls-ask
for _ in {1..60}; do
  [[ -f "$DATA/account.sqlite" ]] && break
  sleep 1
done
[[ -f "$DATA/account.sqlite" ]] || { echo 'The PDS account database did not appear.' >&2; exit 1; }
setfacl -m u:odp-tls-ask:--x "$CONFIG" "$DATA_PARENT" "$DATA"
setfacl -m u:odp-tls-ask:r-- "$CONFIG/pds-hostname" "$DATA/account.sqlite"
for file in "$DATA/account.sqlite-wal" "$DATA/account.sqlite-shm"; do
  [[ ! -f "$file" ]] || setfacl -m u:odp-tls-ask:r-- "$file"
done
install -m 0644 "$SOURCE/systemd/odp-alert@.service" /etc/systemd/system/odp-alert@.service
install -m 0644 "$SOURCE/systemd/odp-pds-health.service" /etc/systemd/system/odp-pds-health.service
install -m 0644 "$SOURCE/systemd/odp-pds-health.timer" /etc/systemd/system/odp-pds-health.timer
install -m 0644 "$SOURCE/systemd/odp-pds-backup.service" /etc/systemd/system/odp-pds-backup.service
install -m 0644 "$SOURCE/systemd/odp-pds-backup.timer" /etc/systemd/system/odp-pds-backup.timer
install -m 0644 "$SOURCE/systemd/odp-pds-tls-ask.service" /etc/systemd/system/odp-pds-tls-ask.service
systemctl daemon-reload
systemctl enable --now odp-pds-health.timer odp-pds-backup.timer odp-pds-tls-ask.service >/dev/null
# This run may have replaced tls-ask.py, so adopt the installed copy.
systemctl restart odp-pds-tls-ask.service

if [[ "$resume" == 'true' ]]; then
  port="$(sed -n 's/^PDS_LOCAL_PORT=//p' "$CONFIG/deploy.env")"
fi
for _ in {1..60}; do
  if curl --silent --fail --max-time 2 "http://127.0.0.1:${port}/xrpc/_health" >/dev/null; then
    break
  fi
  sleep 1
done
if ! curl --silent --fail --max-time 2 "http://127.0.0.1:${port}/xrpc/_health" >/dev/null; then
  echo 'The container started but its health endpoint did not respond. Inspect docker logs odp-pds.' >&2
  exit 1
fi
space_reply="$(curl --silent --max-time 2 "http://127.0.0.1:${port}/xrpc/com.atproto.space.getRepo")"
[[ "$space_reply" == *'Invalid com.atproto.space.getRepo params'* ]] || { echo 'PDS is healthy but the Spaces endpoint did not respond as expected.' >&2; exit 1; }
tls_approved='false'
for _ in {1..20}; do
  if [[ "$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 2 "http://127.0.0.1:31340/?domain=${hostname}")" == '200' ]]; then
    tls_approved='true'
    break
  fi
  sleep 1
done
[[ "$tls_approved" == 'true' ]] || { echo 'The TLS permission service did not approve the PDS hostname.' >&2; exit 1; }
echo "Spaces-capable PDS is running on 127.0.0.1:${port}. Health and backup timers are enabled."
echo 'No public route was created; configure your reverse proxy and DNS separately.'
