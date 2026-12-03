#!/usr/bin/env bash
set -Eeuo pipefail

exec 9>/run/odp-pds.lock
flock -w 30 9

CONFIG='/etc/open-dating-protocol/deploy.env'
COMPOSE='/opt/open-dating-protocol-pds/compose.yaml'
if [[ ! -f "$CONFIG" || ! -f "$COMPOSE" ]]; then
  echo 'PDS deployment files are missing.' >&2
  exit 1
fi

if ! docker inspect odp-pds >/dev/null 2>&1; then
  echo 'PDS container is missing; recreating it from the pinned deployment.'
  docker compose --env-file "$CONFIG" -f "$COMPOSE" up --detach
  exit 0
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
        exit 0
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
