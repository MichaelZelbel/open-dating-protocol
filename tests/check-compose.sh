#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
temporary="$(mktemp -d /tmp/odp-compose-check.XXXXXX)"
cleanup() {
  if [[ "$temporary" == /tmp/odp-compose-check.* ]]; then
    rm -rf -- "$temporary"
  fi
}
trap cleanup EXIT

cat >"$temporary/deploy.env" <<EOF
PDS_IMAGE=ghcr.io/bluesky-social/pds@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93
PDS_ENV_FILE=$temporary/pds.env
PDS_DATA_DIR=$temporary/data
PDS_LOCAL_PORT=31338
EOF
printf 'PDS_HOSTNAME=pds.example.org\n' >"$temporary/pds.env"
mkdir "$temporary/data"
docker compose --env-file "$temporary/deploy.env" -f "$ROOT/deploy/self-host/compose.yaml" config --quiet
echo 'Durable PDS Compose file is valid.'
