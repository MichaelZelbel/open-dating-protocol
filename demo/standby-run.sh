#!/usr/bin/env bash
set -Eeuo pipefail

run_user="$(id -u):$(id -g)"
# Rootless Docker maps the host user to root inside the container, so the host ids would be a stranger
# there and could not read the root-only key the script just made; root in the container is the same user.
docker_security="$(docker info --format '{{join .SecurityOptions " "}}' 2>/dev/null || true)"
if [[ "$docker_security" == *rootless* ]]; then run_user=0:0; fi

if [[ $# -ne 0 ]]; then
  echo 'Usage: bash demo/standby-run.sh' >&2
  exit 2
fi

for tool in docker openssl; do
  command -v "$tool" >/dev/null || { echo "The standby-home lab requires $tool." >&2; exit 1; }
done
docker compose version >/dev/null

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
export ODP_DEMO_TLS_DIR ODP_DEMO_CTL_DIR
ODP_DEMO_TLS_DIR="$(mktemp -d "${TMPDIR:-/tmp}/odp-standby-tls.XXXXXXXX")"
ODP_DEMO_CTL_DIR="$(mktemp -d "${TMPDIR:-/tmp}/odp-standby-ctl.XXXXXXXX")"
project="odp-standby-$(openssl rand -hex 6)"
compose=(docker compose --progress quiet --project-name "$project" --file "$root/standby-compose.yaml")
cleanup() {
  local code=$?
  trap - EXIT
  "${compose[@]}" down --volumes --remove-orphans >/dev/null || code=1
  for name in cert.pem key.pem; do
    [[ ! -e "$ODP_DEMO_TLS_DIR/$name" ]] || rm -- "$ODP_DEMO_TLS_DIR/$name"
  done
  rm -f -- "$ODP_DEMO_CTL_DIR"/* 2>/dev/null || true
  rmdir -- "$ODP_DEMO_TLS_DIR" "$ODP_DEMO_CTL_DIR" || code=1
  exit "$code"
}

export ODP_DEMO_PG_PASSWORD="$(openssl rand -hex 24)"
for home in A B C; do
  export "ODP_DEMO_JWT_$home=$(openssl rand -hex 32)" "ODP_DEMO_ADMIN_$home=$(openssl rand -hex 32)" "ODP_DEMO_PLC_$home=$(openssl rand -hex 32)"
done
trap cleanup EXIT

# The lab PDSs trust just this short-lived certificate; local-address requests are
# confined to this internal network. Only this lab ever runs with a private PLC.
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=accounts-a.odp.test \
  -addext 'subjectAltName=DNS:accounts-a.odp.test,DNS:accounts-b.odp.test,DNS:accounts-c.odp.test,DNS:pds-a.odp.test,DNS:pds-b.odp.test,DNS:pds-c.odp.test' \
  -keyout "$ODP_DEMO_TLS_DIR/key.pem" -out "$ODP_DEMO_TLS_DIR/cert.pem" >/dev/null 2>&1
chmod 755 "$ODP_DEMO_TLS_DIR" "$ODP_DEMO_CTL_DIR"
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

"${compose[@]}" up --detach pg plc pds-a pds-b pds-c
[[ "$(docker network inspect --format '{{.Internal}}' "${project}_default")" == true ]] || {
  echo 'The lab requires an internal network without outbound access.' >&2
  exit 1
}

# The scenario asks this script to destroy home A for good: container and data volume.
"${compose[@]}" run --rm --no-deps --use-aliases --user "$run_user" scenario &
scenario=$!
while kill -0 "$scenario" 2>/dev/null; do
  if [[ -e "$ODP_DEMO_CTL_DIR/destroy-pds-a" && ! -e "$ODP_DEMO_CTL_DIR/pds-a-destroyed" ]]; then
    "${compose[@]}" stop pds-a >/dev/null
    "${compose[@]}" rm --force --stop --volumes pds-a >/dev/null
    docker volume rm "${project}_pds-a-data" >/dev/null
    touch "$ODP_DEMO_CTL_DIR/pds-a-destroyed"
  fi
  sleep 0.5
done
if ! wait "$scenario"; then
  echo 'Standby-home lab failed. Check the scenario error above.' >&2
  exit 1
fi
