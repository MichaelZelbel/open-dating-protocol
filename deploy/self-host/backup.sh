#!/usr/bin/env bash
set -Eeuo pipefail

exec 9>/run/odp-pds.lock
flock -w 120 9

CONFIG='/etc/open-dating-protocol/deploy.env'
COMPOSE='/opt/open-dating-protocol-pds/compose.yaml'
BACKUPS='/var/backups/open-dating-protocol'
DATA_PARENT='/var/lib/open-dating-protocol'
[[ -f "$CONFIG" && -f "$COMPOSE" && -d "$DATA_PARENT/pds" ]] || { echo 'PDS installation is incomplete.' >&2; exit 1; }
install -d -m 0700 "$BACKUPS"

archive="$BACKUPS/odp-pds-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
temporary="$(mktemp "$BACKUPS/.odp-pds-backup.XXXXXX")"
was_running='false'
admission_running='false'
standby_running='false'
if docker inspect odp-pds >/dev/null 2>&1; then
  was_running="$(docker inspect --format '{{.State.Running}}' odp-pds)"
fi
if systemctl is-active --quiet odp-authority-service.service; then
  admission_running='true'
fi
if systemctl is-active --quiet odp-standby-service.service; then
  standby_running='true'
fi

finish() {
  local result=$?
  if [[ "$was_running" == 'true' ]]; then
    docker compose --env-file "$CONFIG" -f "$COMPOSE" up --detach >/dev/null || result=1
  fi
  if [[ "$admission_running" == 'true' ]]; then
    systemctl start odp-authority-service.service || result=1
  fi
  if [[ "$standby_running" == 'true' ]]; then
    systemctl start odp-standby-service.service || result=1
  fi
  [[ ! -f "$temporary" ]] || rm -f -- "$temporary"
  exit "$result"
}
trap finish EXIT
# A Ctrl-C or a stop request must still run finish, so no service stays stopped.
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ "$was_running" == 'true' ]]; then
  docker compose --env-file "$CONFIG" -f "$COMPOSE" stop pds >/dev/null
fi
if [[ "$admission_running" == 'true' ]]; then
  systemctl stop odp-authority-service.service
fi
if [[ "$standby_running" == 'true' ]]; then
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
tar -C "$DATA_PARENT" -czf "$temporary" "${entries[@]}" \
  -C /etc open-dating-protocol
chmod 0600 "$temporary"
tar -tzf "$temporary" >/dev/null
mv -- "$temporary" "$archive"
(cd "$BACKUPS" && sha256sum "$(basename "$archive")" >"$(basename "$archive").sha256")
chmod 0600 "$archive" "$archive.sha256"

# Keep a short local history. A separate off-host copy is required for real recovery.
find "$BACKUPS" -maxdepth 1 -type f -name 'odp-pds-*.tar.gz' -mtime +7 -delete
find "$BACKUPS" -maxdepth 1 -type f -name 'odp-pds-*.tar.gz.sha256' -mtime +7 -delete
printf 'Backup written: %s\n' "$archive"
