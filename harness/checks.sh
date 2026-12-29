#!/usr/bin/env bash
# The repository's own checks, the same as .github/workflows/check.yml, split into the two rungs
# harness/ci.py runs: `static` (syntax, parsing, the Lexicon build) and `unit` (node and Python tests).
# Once apps/cherry-seed/ exists, its build is part of `static` and its unit tests part of `unit`.
# Run from anywhere: python harness/ci.py
set -Eeuo pipefail
cd "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/.."

tmp="$(mktemp -d "${TMPDIR:-/tmp}/odp-checks.XXXXXX")"
trap 'rm -rf -- "$tmp"' EXIT

run_cherry_seed() (
  cd apps/cherry-seed || exit
  if [[ ! -f bun.lock ]]; then
    printf 'Cherry Seed is missing bun.lock.\n' >&2
    exit 1
  fi

  # Bun can run an executable on PATH when a package script is absent.
  if ! node -e '
    const script = require("./package.json").scripts?.[process.argv[1]];
    process.exit(typeof script === "string" && script.trim() ? 0 : 1);
  ' "$1"; then
    printf 'Cherry Seed package.json is missing the %s script.\n' "$1" >&2
    exit 1
  fi

  local bun=(bun)
  if ! command -v bun >/dev/null 2>&1; then
    # The harness host may have Node and npm without a standalone Bun installation.
    bun=(npx --yes --package=bun@1.4.2 -- bun)
  fi
  "${bun[@]}" install --frozen-lockfile --ignore-scripts &&
    "${bun[@]}" run "$1"
)

static() {
  bash -n install/install-pds.sh
  bash install/install-pds.sh --help | grep -q 'This does not install Open Dating Protocol'
  bash -n install/spaces-lab.sh install/spaces-alpha-lab.sh
  bash install/spaces-lab.sh --help | grep -q 'synthetic-data development only'
  bash install/spaces-alpha-lab.sh --help | grep -q 'synthetic-data development only'
  bash -n deploy/self-host/install.sh deploy/self-host/health.sh deploy/self-host/backup.sh deploy/self-host/verify-backup.sh
  bash -n deploy/self-host/offsite-send.sh deploy/self-host/install-offsite-sender.sh deploy/self-host/install-offsite-receiver.sh
  bash -n deploy/self-host/install-home.sh deploy/self-host/check-home-port.sh deploy/self-host/authority-health-generic.sh
  bash -n deploy/self-host/install-authority.sh deploy/self-host/install-production-authority.sh
  bash -n deploy/self-host/install-prerequisites.sh deploy/self-host/compose-version.sh
  bash -n deploy/self-host/pds-user.sh deploy/self-host/pds-rate-limits.sh deploy/self-host/service-packages.sh
  bash -n deploy/self-host/install-cherry-seed.sh deploy/self-host/cherry-seed-app-backup.sh deploy/self-host/restore-cherry-seed.sh
  bash -n deploy/cherry-seed/up.sh deploy/cherry-seed/down.sh deploy/cherry-seed/lab-certificate.sh deploy/cherry-seed/platform-check.sh
  python3 -m py_compile deploy/self-host/check-app-key.py
  bash deploy/self-host/install-prerequisites.sh --help | grep -q 'Docker Engine'
  bash deploy/self-host/install-home.sh --help | grep -q 'one trusted app'
  python3 -m py_compile deploy/self-host/home-preflight.py deploy/self-host/make-recovery-key.py
  bash tests/check-home-ports.sh
  bash deploy/self-host/install-home.sh --help | grep -q 'odp-home.env'
  python3 -m py_compile deploy/self-host/render-home-proxy.py deploy/self-host/tls-ask.py
  python3 -m py_compile deploy/self-host/integrations/godspeed-caddy-ask.py
  node --check deploy/authority-service/create-recovery-key.mjs
  node --check deploy/authority-service/examples.mjs
  grep -q 'examples.mjs' deploy/self-host/install-home.sh
  grep -q 'examples.mjs' deploy/self-host/install-production-authority.sh
  grep -q 'entries+=(examples)' deploy/self-host/backup.sh
  grep -q 'examples/state.json' deploy/self-host/verify-backup.sh
  python3 -m py_compile deploy/self-host/offsite-receive.py deploy/self-host/verify-offsite.py deploy/self-host/spaces-migration-status.py
  bash deploy/self-host/install.sh --help | grep -q 'persistent Open Dating Protocol PDS'
  grep -qx 'WantedBy=multi-user.target' deploy/self-host/systemd/odp-pds-tls-ask.service
  bash tests/check-compose.sh
  bash install/install-pds.sh --verify-source
  for f in spec/profile.schema.json spec/listing.schema.json spec/dating-space.proposal.json \
    spec/examples/profile.json spec/examples/single-profile.json spec/examples/listing.json \
    lexicons/com/opendatingprotocol/defs.json lexicons/com/opendatingprotocol/profile.json \
    lexicons/com/opendatingprotocol/listing.json; do
    python3 -m json.tool "$f" >/dev/null
  done
  mkdir -p "$tmp/lexicons/com/opendatingprotocol"
  cp lexicons/com/opendatingprotocol/{defs,profile,listing,chat,chatMessage}.json "$tmp/lexicons/com/opendatingprotocol/"
  npx --yes @atproto/lex@0.4.8 build --lexicons "$tmp/lexicons" --out "$tmp/lexicon-build"
  python3 tests/check-space-lexicon.py
  for file in deploy/standby-service/*.mjs demo/standby-home.mjs; do node --check "$file"; done
  bash -n demo/standby-run.sh
  for file in tools/account-migration/*.mjs demo/migration-lab.mjs demo/alpha-swap.mjs; do node --check "$file"; done
  bash -n demo/migration-run.sh
  bash -n demo/alpha-swap-run.sh
  (cd deploy/authority-service && npm ci --omit=dev --ignore-scripts)
  node deploy/authority-service/examples.mjs --help | grep -q 'no public PLC write'
  # Cherry Seed (apps/cherry-seed/), once the owner's export has arrived
  if [[ -f apps/cherry-seed/package.json ]]; then
    run_cherry_seed build
  fi
  echo "STATIC_STEPS_DONE"
}

unit() {
  local total=0 out n
  run_node() {
    out="$(node --test --test-reporter=tap "$@" 2>&1)" || { printf '%s\n' "$out"; return 1; }
    n="$(printf '%s\n' "$out" | sed -n 's/^# pass \([0-9][0-9]*\)$/\1/p' | tail -1)"
    total=$((total + ${n:-0}))
  }
  # takeover-plan.test.mjs loads the PLC libraries of the standby service
  (cd deploy/standby-service && npm ci --omit=dev --ignore-scripts >/dev/null)
  run_node deploy/standby-service/*.test.mjs
  run_node deploy/cherry-seed/*.test.mjs demo/*.test.mjs
  run_node tools/account-migration/migrate.test.mjs
  # Linux only (flock); the test says so itself and passes quietly elsewhere
  bash tests/test-authority-health-lock.sh >/dev/null
  (cd deploy/authority-service && npm ci --omit=dev --ignore-scripts >/dev/null)
  run_node deploy/authority-service/*.test.mjs
  # jsonschema in a throwaway environment: uv where it exists (the factory machine has no python3-venv), else venv + pip
  if command -v uv >/dev/null 2>&1; then
    uv venv --quiet --python python3 "$tmp/venv"
    uv pip install --quiet --python "$tmp/venv/bin/python" 'jsonschema==4.25.1'
  else
    python3 -m venv "$tmp/venv"
    "$tmp/venv/bin/pip" install --quiet 'jsonschema==4.25.1'
  fi
  out="$("$tmp/venv/bin/python" -m unittest discover -s tests -v 2>&1)" || { printf '%s\n' "$out"; return 1; }
  n="$(printf '%s\n' "$out" | sed -n 's/^Ran \([0-9][0-9]*\) tests\? in .*/\1/p' | tail -1)"
  total=$((total + ${n:-0}))
  if [[ -f apps/cherry-seed/package.json ]]; then
    out="$(NO_COLOR=1 FORCE_COLOR=0 run_cherry_seed test 2>&1)" || { printf '%s\n' "$out"; return 1; }
    n="$(printf '%s\n' "$out" | sed -n 's/^# pass \([0-9][0-9]*\)$/\1/p; s/^ *Tests  *\([0-9][0-9]*\) passed.*/\1/p' | tail -1)"
    total=$((total + ${n:-0}))
    out="$(run_cherry_seed test:functions 2>&1)" || { printf '%s\n' "$out"; return 1; }
    n="$(printf '%s\n' "$out" | sed -n 's/^Tests  *\([0-9][0-9]*\) passed.*/\1/p' | tail -1)"
    total=$((total + ${n:-0}))
  fi
  echo "Tests  ${total} passed"
}

case "${1:-}" in
  static) static ;;
  unit) unit ;;
  *) echo 'Usage: bash harness/checks.sh static|unit' >&2; exit 2 ;;
esac
