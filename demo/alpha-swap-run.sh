#!/usr/bin/env bash
set -Eeuo pipefail

# Probe: write data with the Spaces alpha image, stop it, start the beta image on the same data directory, and
# read the data back. Isolated like the labs (internal network, private identity directory, nothing left behind).
if [[ $# -ne 0 ]]; then
  echo 'Usage: bash demo/alpha-swap-run.sh' >&2
  exit 2
fi
for tool in docker openssl; do
  command -v "$tool" >/dev/null || { echo "The alpha-swap probe requires $tool." >&2; exit 1; }
done
docker compose version >/dev/null

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
alpha=ghcr.io/bluesky-social/atproto@sha256:70073bb96e55cfd967af0a10fcade42f0c85c1c372c81a61ee3f32601d14a741
beta=ghcr.io/bluesky-social/pds@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93
project="odp-swap-$(openssl rand -hex 6)"
compose=(docker compose --progress quiet --project-name "$project" --file "$root/alpha-swap-compose.yaml")
cleanup() {
  local code=$?
  trap - EXIT
  "${compose[@]}" down --volumes --remove-orphans >/dev/null || code=1
  exit "$code"
}
trap cleanup EXIT

# The identity directory image is built from a pinned commit of the official source, as the labs do.
if ! docker image inspect odp-plc-lab:29f1a70 >/dev/null 2>&1; then
  docker build --quiet --tag odp-plc-lab:29f1a70 --file packages/server/Dockerfile     'https://github.com/did-method-plc/did-method-plc.git#29f1a70ee9f6f80a25946cac103b2f745e371334' >/dev/null
fi
export ODP_SWAP_PG ODP_SWAP_JWT ODP_SWAP_ADMIN ODP_SWAP_ROT ODP_SWAP_PASSWORD ODP_SWAP_IMAGE ODP_SWAP_PHASE
ODP_SWAP_PG="$(openssl rand -hex 24)" ODP_SWAP_JWT="$(openssl rand -hex 32)" ODP_SWAP_ADMIN="$(openssl rand -hex 24)"
ODP_SWAP_ROT="$(openssl rand -hex 32)" ODP_SWAP_PASSWORD="$(openssl rand -hex 24)"

# The scenario runs as root in its container: rootless Docker maps the host user to root there, and on a rootful
# daemon root writes to its own state volume.
ODP_SWAP_IMAGE="$alpha" ODP_SWAP_PHASE=write
"${compose[@]}" up --detach pg plc pds
"${compose[@]}" run --rm --no-deps --user 0:0 scenario
echo "== Stopping the alpha image and starting the beta image on the same data directory"
"${compose[@]}" stop pds >/dev/null
"${compose[@]}" rm --force pds >/dev/null
ODP_SWAP_IMAGE="$beta" ODP_SWAP_PHASE=read
"${compose[@]}" up --detach pds
"${compose[@]}" run --rm --no-deps --user 0:0 scenario
echo "== What the beta PDS reported while it ran on the alpha data directory (distinct messages)"
"${compose[@]}" logs --no-log-prefix pds 2>&1 | grep -oE '"(msg|message)":"[^"]*"' | sort -u | head -12 || true
