#!/usr/bin/env bash
set -Eeuo pipefail

run_user="$(id -u):$(id -g)"
# Rootless Docker maps the host user to root inside the container, so the host ids would be a stranger
# there and could not read the root-only key the script just made; root in the container is the same user.
docker_security="$(docker info --format '{{join .SecurityOptions " "}}' 2>/dev/null || true)"
if [[ "$docker_security" == *rootless* ]]; then run_user=0:0; fi

if [[ $# -ne 0 ]]; then
  echo 'Usage: bash demo/migration-run.sh' >&2
  exit 2
fi

for tool in docker openssl awk; do
  command -v "$tool" >/dev/null || { echo "The account-migration lab requires $tool." >&2; exit 1; }
done
docker compose version >/dev/null

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
export ODP_DEMO_TLS_DIR
ODP_DEMO_TLS_DIR="$(mktemp -d "${TMPDIR:-/tmp}/odp-migration-tls.XXXXXXXX")"
project="odp-migration-$(openssl rand -hex 6)"
compose=(docker compose --progress quiet --project-name "$project" --file "$root/migration-compose.yaml")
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
for home in A B; do
  export "ODP_DEMO_JWT_$home=$(openssl rand -hex 32)" "ODP_DEMO_ADMIN_$home=$(openssl rand -hex 32)" "ODP_DEMO_PLC_$home=$(openssl rand -hex 32)"
done
trap cleanup EXIT

# The lab PDSs trust just this short-lived certificate; local-address requests are
# confined to this internal network. Only this lab ever runs with a private PLC.
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=pds-a.odp.test \
  -addext 'subjectAltName=DNS:pds-a.odp.test,DNS:pds-b.odp.test' \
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
  echo 'The lab requires an internal network without outbound access.' >&2
  exit 1
}

"${compose[@]}" run --rm --no-deps --use-aliases --user "$run_user" scenario | awk '
  { print; fflush() }
  /^  ok  Rowan can read / { member_verified = 1 }
  /^      deactivated the account on the source$/ {
    source_deactivated = 1
    if (!member_verified) early_deactivation = 1
  }
  END {
    if (early_deactivation || !source_deactivated) {
      print "The lab must verify the admitted member before deactivating the source." > "/dev/stderr"
      exit 1
    }
  }
' || {
  echo 'Account-migration lab failed. Check the scenario error above.' >&2
  exit 1
}
