#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE='ghcr.io/bluesky-social/pds@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93'
# A number with no entry in the image's /etc/passwd, as the locked account odp-pds has on a real server.
RUN_AS='4242:4242'
temporary="$(mktemp -d /tmp/odp-durable-smoke.XXXXXX)"
compose_attempted=0
data_setup_attempted=0

compose() {
  PDS_IMAGE="$IMAGE" PDS_ENV_FILE="$temporary/pds.env" PDS_DATA_DIR="$temporary/data" PDS_LOCAL_PORT=0 PDS_RUN_AS="$RUN_AS" \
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
with_data_as_root "chown $RUN_AS /pds && chmod 700 /pds" >/dev/null
cat >"$temporary/smoke.yaml" <<EOF
services:
  pds:
    container_name: $project-pds
EOF
bypass_key="$(openssl rand -hex 32)"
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
PDS_RATE_LIMITS_ENABLED=true
PDS_RATE_LIMIT_BYPASS_KEY=$bypass_key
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

# The container runs as a number with no entry in the image's /etc/passwd, and the data is its own.
running_as="$(docker exec "$project-pds" id -u):$(docker exec "$project-pds" id -g)"
[[ "$running_as" == "$RUN_AS" ]] || { echo "The PDS runs as $running_as, not as $RUN_AS." >&2; exit 1; }

# Password guessing is limited: the 31st wrong password for one account inside five minutes is refused (429),
# a request carrying the bypass key is not, and visitors behind a proxy that sets X-Forwarded-For are counted
# one by one. A refused request is 429; a wrong password is 401.
sign_in() {
  curl --silent --output /dev/null --write-out '%{http_code}' --max-time 5 --request POST \
    --header 'content-type: application/json' "$@" \
    --data '{"identifier":"nobody.pds.example.org","password":"wrong"}' \
    "http://${address}/xrpc/com.atproto.server.createSession"
}
codes=''
for _ in {1..30}; do codes+="$(sign_in --header 'X-Forwarded-For: 203.0.113.10') "; done
[[ "$(tr ' ' '\n' <<<"$codes" | sort -u | grep -v '^$')" == '401' ]] || { echo "The first 30 wrong passwords were not all answered with 401: $codes" >&2; exit 1; }
[[ "$(sign_in --header 'X-Forwarded-For: 203.0.113.10')" == '429' ]] || { echo 'The 31st wrong password was not refused.' >&2; exit 1; }
[[ "$(sign_in --header 'X-Forwarded-For: 203.0.113.11')" == '401' ]] || { echo 'A second visitor was counted with the first.' >&2; exit 1; }
[[ "$(sign_in --header 'X-Forwarded-For: 203.0.113.10' --header "x-ratelimit-bypass: $bypass_key")" == '401' ]] || { echo 'The bypass key did not lift the limit.' >&2; exit 1; }
echo 'Sign-in limits: 31st wrong password refused, a second visitor and the bypass key not.'
