#!/usr/bin/env bash
# One command shows, with invented people, that chats move: bash demo/chats-run.sh [--keep | --stop]
# It is demo/run.sh with the chat proof (demo/chats-lab.mjs) as its scenario, two Cherry Seed instances and a mail catcher.
set -Eeuo pipefail
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
export ODP_DEMO_SUITE=chats
if [[ "${1:-}" == --prepare ]]; then
  # With the lab kept: three chats ready to try by hand, and the sheet that says how (demo/chats-try.mjs).
  work="$(tr '\0' '\n' < "${XDG_STATE_HOME:-$HOME/.local/state}/odp-demo/run" | sed -n 3p)"
  [[ -n "$work" && -d "$work" ]] || { echo 'There is no kept chat lab. Start it with: bash demo/chats-run.sh --keep' >&2; exit 1; }
  NODE_EXTRA_CA_CERTS="$work/tls/ca.pem" exec node "$here/chats-try.mjs"
fi
# The kept lab lives in the user's own folder, not in /tmp: a server restart or a tmp cleaner must not take its keys and data.
export ODP_DEMO_WORK_ROOT="${ODP_DEMO_WORK_ROOT:-$HOME/.odp-try/work}"
mkdir -p -m 700 "$ODP_DEMO_WORK_ROOT"
exec bash "$here/run.sh" "$@"
