#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE='ghcr.io/bluesky-social/atproto@sha256:70073bb96e55cfd967af0a10fcade42f0c85c1c372c81a61ee3f32601d14a741'
PORT='31339'
temporary="$(mktemp -d /tmp/odp-durable-smoke.XXXXXX)"
started=0

cleanup() {
  local result=$?
  if [[ "$started" -eq 1 ]]; then
    if [[ "$result" -ne 0 ]]; then
      docker logs --tail 35 odp-pds >&2 || true
    fi
    docker compose --env-file "$temporary/deploy.env" -f "$ROOT/deploy/self-host/compose.yaml" down >/dev/null 2>&1 || true
  fi
  if [[ "$temporary" == /tmp/odp-durable-smoke.* ]]; then
    rm -rf -- "$temporary"
  fi
  exit "$result"
}
trap cleanup EXIT

docker info >/dev/null
if docker inspect odp-pds >/dev/null 2>&1; then
  echo 'A durable PDS container already exists here. Refusing to test over it.' >&2
  exit 1
fi
mkdir "$temporary/data"
chmod 0700 "$temporary/data"
docker run --rm --network none --user root --volume "$temporary/data:/pds" \
  --entrypoint sh "$IMAGE" -c 'chown 1000:1000 /pds && chmod 700 /pds' >/dev/null
cat >"$temporary/deploy.env" <<EOF
PDS_IMAGE=$IMAGE
PDS_ENV_FILE=$temporary/pds.env
PDS_DATA_DIR=$temporary/data
PDS_LOCAL_PORT=$PORT
EOF
cat >"$temporary/pds.env" <<EOF
PDS_HOSTNAME=pds.example.org
PDS_PORT=3000
PDS_DATA_DIRECTORY=/pds
PDS_BLOBSTORE_DISK_LOCATION=/pds/blocks
PDS_JWT_SECRET=$(openssl rand -hex 32)
PDS_ADMIN_PASSWORD=$(openssl rand -hex 32)
PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX=$(openssl rand -hex 32)
PDS_CONTACT_EMAIL_ADDRESS=admin@example.org
PDS_INVITE_REQUIRED=true
PDS_DID_PLC_URL=https://plc.directory
PDS_CRAWLERS=https://bsky.network
PDS_EMAIL_SMTP_URL=
PDS_EMAIL_FROM_ADDRESS=
EOF
chmod 0600 "$temporary/pds.env" "$temporary/deploy.env"
docker compose --env-file "$temporary/deploy.env" -f "$ROOT/deploy/self-host/compose.yaml" up --detach >/dev/null
started=1

for _ in {1..60}; do
  if curl --silent --fail --max-time 2 "http://127.0.0.1:${PORT}/xrpc/_health" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
health="$(curl --silent --fail --max-time 2 "http://127.0.0.1:${PORT}/xrpc/_health")"
space="$(curl --silent --max-time 2 "http://127.0.0.1:${PORT}/xrpc/com.atproto.space.getRepo")"
[[ "$space" == *'Invalid com.atproto.space.getRepo params'* ]] || { echo 'Spaces endpoint did not validate a request.' >&2; exit 1; }
printf 'Durable Compose PDS health: %s\nSpaces endpoint present.\n' "$health"
