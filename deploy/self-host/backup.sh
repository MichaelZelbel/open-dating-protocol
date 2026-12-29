#!/usr/bin/env bash
set -Eeuo pipefail

exec 9>/run/odp-pds.lock
flock -w 120 9 || { echo 'The PDS is busy (an installer or another backup is probably running). No backup was made. Run this again in a few minutes.' >&2; exit 1; }

CONFIG='/etc/open-dating-protocol/deploy.env'
COMPOSE='/opt/open-dating-protocol-pds/compose.yaml'
BACKUPS='/var/backups/open-dating-protocol'
DATA_PARENT='/var/lib/open-dating-protocol'
[[ -f "$CONFIG" && -f "$COMPOSE" && -d "$DATA_PARENT/pds" ]] || { echo 'PDS installation is incomplete.' >&2; exit 1; }
install -d -m 0700 "$BACKUPS"

archive="$BACKUPS/odp-pds-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
# A run that was killed (a power cut, no memory) left its copy behind. This run holds the lock, so nobody uses it.
rm -rf -- "$BACKUPS"/.odp-pds-backup.*
temporary="$(mktemp "$BACKUPS/.odp-pds-backup.XXXXXX")"
copy="$(mktemp -d "$BACKUPS/.odp-pds-backup.XXXXXX")"
was_running='false'
admission_running='false'
standby_running='false'
# The services this run stopped and has not started again yet. Each is started at most once: right after the
# home's own data is copied (nothing reads it after that), or by the trap on any failure or signal before that.
pds_stopped='false'
admission_stopped='false'
standby_stopped='false'
restart_failed='false'
if docker inspect odp-pds >/dev/null 2>&1; then
  was_running="$(docker inspect --format '{{.State.Running}}' odp-pds)"
fi
if systemctl is-active --quiet odp-authority-service.service; then
  admission_running='true'
fi
if systemctl is-active --quiet odp-standby-service.service; then
  standby_running='true'
fi

# A service that does not come back is a failure of the backup, but every service still gets its start.
start_services() {
  if [[ "$pds_stopped" == 'true' ]]; then
    pds_stopped='false'
    docker compose --env-file "$CONFIG" -f "$COMPOSE" up --detach >/dev/null || restart_failed='true'
  fi
  if [[ "$admission_stopped" == 'true' ]]; then
    admission_stopped='false'
    systemctl start odp-authority-service.service || restart_failed='true'
  fi
  if [[ "$standby_stopped" == 'true' ]]; then
    standby_stopped='false'
    systemctl start odp-standby-service.service || restart_failed='true'
  fi
  return 0
}

finish() {
  local result=$?
  start_services
  [[ "$restart_failed" != 'true' ]] || result=1
  rm -rf -- "$temporary" "$copy"
  exit "$result"
}
trap finish EXIT
# A Ctrl-C or a stop request must still run finish, so no service stays stopped.
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ "$was_running" == 'true' ]]; then
  # Marked before the stop, so a stop that fails half way is still followed by a start.
  pds_stopped='true'
  docker compose --env-file "$CONFIG" -f "$COMPOSE" stop pds >/dev/null
fi
if [[ "$admission_running" == 'true' ]]; then
  admission_stopped='true'
  systemctl stop odp-authority-service.service
fi
if [[ "$standby_running" == 'true' ]]; then
  standby_stopped='true'
  systemctl stop odp-standby-service.service
fi
entries=(pds)
[[ ! -d "$DATA_PARENT/admission" ]] || entries+=(admission)
# The fictional did:web examples keep the only copy of each example account
# password and signing key in examples/state.json, and their published
# documents under examples/did. Without both a restored home cannot serve or
# sign for those ten identities again.
[[ ! -d "$DATA_PARENT/examples" ]] || entries+=(examples)
# A home that is another home's standby keeps its enrolled members' copies,
# rotation keys and its attestation key in standby/. Losing it loses the
# standby's keys, so it belongs in the daily backup (and it is mode 700, so the
# archive stays mode 600 like the rest).
[[ ! -d "$DATA_PARENT/standby" ]] || entries+=(standby)
# The home is stopped only while its own data is copied. Compressing takes far longer than copying, so that happens
# after the start, from the copy.
for entry in "${entries[@]}"; do cp -a -- "$DATA_PARENT/$entry" "$copy/$entry"; done
cp -a -- "$(dirname -- "$CONFIG")" "$copy/open-dating-protocol"
start_services
# The nightly snapshots of the apps installed beside this home (cherry-seed-app-backup.sh, run at 03:00 UTC) hold
# each app's database, files and secrets. They are root-only and already finished, so they go into this archive
# as they are, with the home running, and with it into the encrypted off-host copy. A home without an app has no
# such directory.
apps=()
[[ ! -d "$DATA_PARENT/apps" ]] || apps=(-C "$DATA_PARENT" apps)
tar -czf "$temporary" -C "$copy" "${entries[@]}" open-dating-protocol "${apps[@]}"
rm -rf -- "$copy"
chmod 0600 "$temporary"
tar -tzf "$temporary" >/dev/null
mv -- "$temporary" "$archive"
(cd "$BACKUPS" && sha256sum "$(basename "$archive")" >"$(basename "$archive").sha256")
chmod 0600 "$archive" "$archive.sha256"

# Keep a short local history. A separate off-host copy is required for real recovery.
find "$BACKUPS" -maxdepth 1 -type f -name 'odp-pds-*.tar.gz' -mtime +7 -delete
find "$BACKUPS" -maxdepth 1 -type f -name 'odp-pds-*.tar.gz.sha256' -mtime +7 -delete
printf 'Backup written: %s\n' "$archive"
