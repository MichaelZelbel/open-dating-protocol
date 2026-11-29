#!/usr/bin/env bash
set -Eeuo pipefail

if [[ $# -eq 1 && ( "$1" == --help || "$1" == -h ) ]]; then
  echo 'Usage: bash deploy/cherry-seed/dev.sh PORT'
  echo 'Starts a disposable Cherry Seed with a local home on 127.0.0.1. Press Ctrl-C to remove it.'
  exit 0
fi
if [[ $# -ne 1 || ! "$1" =~ ^[1-9][0-9]{3,4}$ ]] || (( $1 < 1024 || $1 > 65535 )); then
  echo 'Usage: bash deploy/cherry-seed/dev.sh PORT (1024-65535)' >&2
  exit 2
fi

for tool in node openssl curl timeout; do
  command -v "$tool" >/dev/null || { echo "Cherry Seed requires $tool." >&2; exit 1; }
done

here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
port="$1"
# Let the OS pick two auxiliary ports while all three sockets are held open.
ports="$(node --input-type=module - "$port" <<'NODE'
import net from 'node:net'
const sockets = []
try {
  for (const port of [Number(process.argv[2]), 0, 0]) {
    const socket = net.createServer()
    await new Promise((resolve, reject) => {
      socket.once('error', reject).listen(port, '127.0.0.1', resolve)
    })
    sockets.push(socket)
  }
  console.log(...sockets.slice(1).map(socket => socket.address().port))
} finally {
  for (const socket of sockets) socket.close()
}
NODE
)"
read -r api_port home_port <<< "$ports"
# up.sh derives its project and state directory from the name, truncated to 30 characters.
name="Cherry Seed Dev $(openssl rand -hex 7)"
XDG_STATE_HOME="$(mktemp -d "${TMPDIR:-/tmp}/cherry-seed-dev.XXXXXXXX")"
export XDG_STATE_HOME
child=''

cleanup() {
  local status=$? cleanup_status=0
  trap - EXIT
  # Finish cancelling startup before teardown so it cannot recreate the resources.
  trap '' INT TERM HUP
  if [[ -n "$child" ]]; then
    kill -TERM "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
  timeout --kill-after=5s 30s bash "$here/down.sh" --name "$name" || cleanup_status=1
  rmdir -- "$XDG_STATE_HOME" || cleanup_status=1
  if (( cleanup_status != 0 )); then
    echo "Could not remove $name." >&2
    if (( status == 0 )); then status=1; fi
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 0' INT TERM HUP

echo "Starting disposable instance: $name"
timeout --kill-after=5s 175s bash "$here/up.sh" --with-home --name "$name" --port "$port" \
  --api-port "$api_port" --home-port "$home_port" &
child=$!
wait "$child"
child=''

url="http://127.0.0.1:$port/"
# Compose readiness alone doesn't establish that the landing route answers.
for (( attempt = 0; attempt < 5; attempt++ )); do
  # The streamed HTML can contain NUL bytes, which Bash cannot store.
  if page="$(curl --noproxy '*' --silent --max-time 1 --write-out '\n%{http_code}' "$url" | tr -d '\000')" &&
     [[ "$page" == *$'\n200' && "$page" == *"<title>$name: find your kind of together</title>"* ]]; then
    echo "Cherry Seed landing page ready at $url"
    sleep infinity &
    child=$!
    wait "$child"
    exit 1
  fi
  sleep 1
done
echo "Expected the $name landing page (HTTP 200) at $url." >&2
exit 1
