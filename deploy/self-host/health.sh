#!/usr/bin/env bash
set -Eeuo pipefail

# State that must survive from one run to the next lives under /run (it is cleared by a reboot).
LOCK="${ODP_PDS_LOCK:-/run/odp-pds.lock}"
STATE="${ODP_HEALTH_STATE:-/run}"
LOCK_SEEN="$STATE/odp-pds-health.lock-seen"
REPAIRS="$STATE/odp-pds-health.repairs"

# The nightly backup holds this lock on purpose, so a held lock is no failure: skip quietly. A lock
# held for more than about an hour is a hung backup, and that is a real failure.
# The account service check takes the same lock for a moment, and both timers can fire in the same second
# every time, so wait for it first: without that this check never ran and reported a hung backup.
exec 9>"$LOCK"
if ! flock -w "${ODP_HEALTH_LOCK_WAIT:-20}" 9; then
  now="$(date -u +%s)"
  since="$(cat "$LOCK_SEEN" 2>/dev/null || true)"
  if [[ ! "$since" =~ ^[0-9]+$ ]]; then
    printf '%s\n' "$now" >"$LOCK_SEEN"
    exit 0
  fi
  if (( now - since > ${ODP_HEALTH_LOCK_LIMIT:-3600} )); then
    echo 'The PDS lock has been held for over an hour; the backup is probably hung.' >&2
    exit 1
  fi
  exit 0
fi
rm -f "$LOCK_SEEN"

# A repair is not a pass: the check fails when it had to repair the container again and again.
# The first repair is normal (exit 0); a second one in a row, with no healthy check between, fails.
repaired() {
  local count
  count="$(cat "$REPAIRS" 2>/dev/null || true)"
  [[ "$count" =~ ^[0-9]+$ ]] || count=0
  count=$((count + 1))
  printf '%s\n' "$count" >"$REPAIRS"
  if (( count >= 2 )); then
    echo "The PDS container needed a repair $count times in a row without a healthy check in between." >&2
    exit 1
  fi
  exit 0
}
# Only a check that found everything healthy ends the alert incident. "Starting", a held lock and a first repair
# also exit 0, but nothing was healthy then, so the incident stays open and no second mail follows an hour later.
# Ending the incident can never make this check fail, whatever happens to the alert script.
healthy() {
  rm -f "$REPAIRS"
  local alert=/opt/open-dating-protocol-pds/odp-alert.py
  if [[ -x "$alert" ]]; then "$alert" clear odp-pds-health.service >/dev/null 2>&1 || true; fi
  exit 0
}

CONFIG='/etc/open-dating-protocol/deploy.env'
COMPOSE='/opt/open-dating-protocol-pds/compose.yaml'
if [[ ! -f "$CONFIG" || ! -f "$COMPOSE" ]]; then
  echo 'PDS deployment files are missing.' >&2
  exit 1
fi

if ! docker inspect odp-pds >/dev/null 2>&1; then
  echo 'PDS container is missing; recreating it from the pinned deployment.'
  docker compose --env-file "$CONFIG" -f "$COMPOSE" up --detach
  repaired
fi

state="$(docker inspect --format '{{.State.Status}}' odp-pds)"
health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' odp-pds)"
case "$state:$health" in
  running:starting) exit 0 ;;
  running:healthy)
    port="$(sed -n 's/^PDS_LOCAL_PORT=//p' "$CONFIG")"
    if [[ "$port" =~ ^[0-9]+$ ]] &&
       curl --silent --fail --max-time 3 "http://127.0.0.1:${port}/xrpc/_health" >/dev/null; then
      space_reply="$(curl --silent --max-time 3 "http://127.0.0.1:${port}/xrpc/com.atproto.space.getRepo" 2>/dev/null || true)"
      if [[ "$space_reply" == *'Invalid com.atproto.space.getRepo params'* ]]; then
        # The beta PDS reports its background Spaces migration in the health answer; a failing count is unhealthy.
        # Restarting does not repair it, so this only reports (the PDS retries on its own).
        migration="$(curl --silent --max-time 3 "http://127.0.0.1:${port}/xrpc/_health" 2>/dev/null || true)"
        status_tool="$(dirname -- "${BASH_SOURCE[0]}")/spaces-migration-status.py"
        if [[ -f "$status_tool" ]]; then
          printf '%s' "$migration" | python3 "$status_tool" || exit 1
        fi
        # The main destination is offsite-backup.env; extra ones are offsite-backup.d/NAME.env.
        for config in /etc/open-dating-protocol/offsite-backup.env /etc/open-dating-protocol/offsite-backup.d/*.env; do
          [[ -f "$config" ]] || continue
          suffix=''
          if [[ "$config" == */offsite-backup.d/*.env ]]; then suffix=".$(basename "$config" .env)"; fi
          timestamp="$(cat "/var/lib/open-dating-protocol/offsite-last-success$suffix" 2>/dev/null || true)"
          if [[ ! "$timestamp" =~ ^[0-9]+$ ]] || (( $(date -u +%s) - timestamp > 172800 )); then
            echo "The encrypted off-host backup${suffix:+ to ${suffix#.}} has not succeeded within 48 hours." >&2
            exit 1
          fi
        done
        healthy
      fi
    fi
    echo 'PDS or Spaces endpoint failed its check; restarting the PDS container only.'
    docker restart odp-pds >/dev/null
    ;;
  running:unhealthy)
    echo 'PDS container is unhealthy; restarting that container only.'
    docker restart odp-pds >/dev/null
    ;;
  *)
    echo "PDS container is $state; starting it from the pinned deployment."
    docker compose --env-file "$CONFIG" -f "$COMPOSE" up --detach
    ;;
esac
repaired
