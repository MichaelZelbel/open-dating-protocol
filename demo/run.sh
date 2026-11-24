#!/usr/bin/env bash
set -Eeuo pipefail

run_user="$(id -u):$(id -g)"
# Rootless Docker maps the host user to root inside the container, so the host ids would be a stranger
# there and could not read the root-only key the script just made; root in the container is the same user.
docker_security="$(docker info --format '{{join .SecurityOptions " "}}' 2>/dev/null || true)"
if [[ "$docker_security" == *rootless* ]]; then run_user=0:0; fi

if [[ $# -ne 0 ]]; then
  echo 'Usage: bash demo/run.sh' >&2
  exit 2
fi

for tool in docker openssl; do
  command -v "$tool" >/dev/null || { echo "The two-home demo requires $tool." >&2; exit 1; }
done
docker compose version >/dev/null

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
export ODP_DEMO_TLS_DIR
ODP_DEMO_TLS_DIR="$(mktemp -d "${TMPDIR:-/tmp}/odp-two-homes.XXXXXXXX")"
project="odp-two-homes-$(openssl rand -hex 6)"
compose=(docker compose --progress quiet --project-name "$project" --file "$root/compose.yaml")
cleanup() {
  local code=$?
  trap - EXIT
  "${compose[@]}" down --volumes --remove-orphans >/dev/null || code=1
  for name in cert.pem key.pem; do
    [[ ! -e "$ODP_DEMO_TLS_DIR/$name" ]] || rm -- "$ODP_DEMO_TLS_DIR/$name"
  done
  rmdir -- "$ODP_DEMO_TLS_DIR" || code=1
  exit "$code"
}

export ODP_DEMO_PG_PASSWORD="$(openssl rand -hex 24)"
export ODP_DEMO_JWT_A="$(openssl rand -hex 32)" ODP_DEMO_JWT_B="$(openssl rand -hex 32)"
export ODP_DEMO_ADMIN_A="$(openssl rand -hex 32)" ODP_DEMO_ADMIN_B="$(openssl rand -hex 32)"
export ODP_DEMO_PLC_A="$(openssl rand -hex 32)" ODP_DEMO_PLC_B="$(openssl rand -hex 32)"
trap cleanup EXIT

# Both lab PDSs trust just this additional, short-lived certificate. The only
# setting that allows local requests is confined to this internal network.
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=accounts-a.odp.test \
  -addext 'subjectAltName=DNS:accounts-a.odp.test,DNS:accounts-b.odp.test,DNS:pds-a.odp.test,DNS:pds-b.odp.test' \
  -keyout "$ODP_DEMO_TLS_DIR/key.pem" -out "$ODP_DEMO_TLS_DIR/cert.pem" >/dev/null 2>&1
chmod 755 "$ODP_DEMO_TLS_DIR"
chmod 644 "$ODP_DEMO_TLS_DIR/cert.pem"
images="$("${compose[@]}" config --images | sort -u)"
while IFS= read -r image; do
  if docker image inspect "$image" >/dev/null 2>&1; then continue; fi
  if [[ "$image" == odp-plc-lab:29f1a70 ]]; then
    docker build --quiet --tag "$image" --file packages/server/Dockerfile \
      'https://github.com/did-method-plc/did-method-plc.git#29f1a70ee9f6f80a25946cac103b2f745e371334' >/dev/null
  else
    docker pull "$image" >/dev/null
  fi
done <<< "$images"

"${compose[@]}" up --detach pg plc pds-a pds-b
[[ "$(docker network inspect --format '{{.Internal}}' "${project}_default")" == true ]] || {
  echo 'The demo requires an internal network without outbound access.' >&2
  exit 1
}
if ! "${compose[@]}" run --rm --no-deps --use-aliases --user "$run_user" scenario; then
  echo 'Two-home demo failed. Check the scenario error above.' >&2
  exit 1
fi
