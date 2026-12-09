#!/usr/bin/env bash
# Proves the account-service health checks stay out of the way while the nightly backup holds
# the PDS lock, and still restart a dead service when nobody holds it. Linux only; uses a
# temporary lock path and stub curl/systemctl/logger/sleep, so it touches nothing real.
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
[[ "$(uname -s)" == 'Linux' ]] || { echo 'This test needs Linux (flock).'; exit 0; }
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/bin"
cat >"$tmp/bin/curl" <<'STUB'
#!/usr/bin/env bash
exit 22
STUB
cat >"$tmp/bin/systemctl" <<'STUB'
#!/usr/bin/env bash
echo "$*" >>"$STUB_LOG"
STUB
cat >"$tmp/bin/logger" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
cat >"$tmp/bin/sleep" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
chmod +x "$tmp"/bin/*
export PATH="$tmp/bin:$PATH" STUB_LOG="$tmp/restarts" ODP_PDS_LOCK="$tmp/pds.lock"

for script in deploy/self-host/authority-health-generic.sh deploy/authority-service/health.sh; do
  : >"$STUB_LOG"
  # the backup holds the lock: the check must exit 0 and must not restart anything
  (
    exec 8>"$ODP_PDS_LOCK"
    flock -n 8
    bash "$ROOT/$script"
  )
  [[ ! -s "$STUB_LOG" ]] || { echo "FAIL: $script restarted the service while the lock was held" >&2; exit 1; }
  # The production script mails and writes under /run when the service stays down, so the
  # "nobody holds the lock" half runs on the generic script only.
  [[ "$script" == deploy/self-host/* ]] || { echo "ok: $script"; continue; }
  # nobody holds the lock and the service is down: the check must restart it (and then fail)
  if bash "$ROOT/$script"; then echo "FAIL: $script should report an unrecovered service" >&2; exit 1; fi
  grep -q 'restart odp-authority-service.service' "$STUB_LOG" || { echo "FAIL: $script did not restart a dead service" >&2; exit 1; }
  echo "ok: $script"
done
