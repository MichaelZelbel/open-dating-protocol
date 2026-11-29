#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE='ghcr.io/bluesky-social/atproto@sha256:70073bb96e55cfd967af0a10fcade42f0c85c1c372c81a61ee3f32601d14a741'
temporary="$(mktemp -d /tmp/odp-durable-smoke.XXXXXX)"
compose_attempted=0
data_setup_attempted=0

compose() {
  PDS_IMAGE="$IMAGE" PDS_ENV_FILE="$temporary/pds.env" PDS_DATA_DIR="$temporary/data" PDS_LOCAL_PORT=0 \
    docker compose --project-name "$project" \
    --file "$ROOT/deploy/self-host/compose.yaml" --file "$temporary/smoke.yaml" "$@"
}

with_data_as_root() {
  docker run --rm --network none --user root \
    --mount "type=bind,source=$temporary/data,target=/pds" \
    --entrypoint sh "$IMAGE" -c "$1"
}

cleanup() {
  local result=$?
  local cleanup_result=0
  if (( compose_attempted )); then
    if (( result != 0 )); then
      compose logs --tail 35 pds >&2 || true
    fi
    compose down --volumes || cleanup_result=$?
  fi
  if (( cleanup_result == 0 && data_setup_attempted )); then
    # Container root can remove files owned by subordinate IDs under rootless
    # Docker. The host can then unlink the empty mount directory from its parent.
    with_data_as_root 'find /pds -mindepth 1 -delete' &&
      rmdir -- "$temporary/data" || cleanup_result=$?
  fi
  if (( cleanup_result == 0 )); then
    rm -rf -- "$temporary" || cleanup_result=$?
  fi
  if (( cleanup_result != 0 )); then
    echo "Durable smoke cleanup failed for $project ($temporary)." >&2
  fi
  exit "$(( result != 0 ? result : cleanup_result ))"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Encode the case-sensitive mktemp suffix using Compose-safe characters.
suffix="${temporary##*.}"
project="odp-durable-smoke-$(printf '%s' "$suffix" | od -An -v -tx1 | tr -d '[:space:]')"

printf 'Durable smoke project: %s\nDurable smoke scratch: %s\n' "$project" "$temporary"
docker info >/dev/null
mkdir -m 0700 "$temporary/data"
data_setup_attempted=1
with_data_as_root 'chown 1000:1000 /pds && chmod 700 /pds' >/dev/null
cat >"$temporary/smoke.yaml" <<EOF
services:
  pds:
    container_name: $project-pds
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
chmod 0600 "$temporary/pds.env"
compose_attempted=1
compose up --detach >/dev/null
address="$(compose port pds 3000)"

for _ in {1..60}; do
  if curl --silent --fail --max-time 2 "http://${address}/xrpc/_health" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
health="$(curl --silent --fail --max-time 2 "http://${address}/xrpc/_health")"
space="$(curl --silent --max-time 2 "http://${address}/xrpc/com.atproto.space.getRepo")"
[[ "$space" == *'Invalid com.atproto.space.getRepo params'* ]] || { echo 'Spaces endpoint did not validate a request.' >&2; exit 1; }
printf 'Durable Compose PDS health: %s\nSpaces endpoint present.\n' "$health"
