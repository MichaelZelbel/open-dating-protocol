#!/usr/bin/env bash
set -Eeuo pipefail

# Synthetic-only Spaces lab, on the AT Protocol Spaces public beta (stock PDS 0.4.x distribution, @atproto/pds 0.6.x). PDS, PLC and PostgreSQL have no internet route.
# Only the narrow HTTP bridge is bound on the host, at 127.0.0.1.
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
PDS_IMAGE='ghcr.io/bluesky-social/pds@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93'
PG_IMAGE='postgres@sha256:81e77a4833487b8132fe4b00bedd39dc3f74b8641e387f19312a48f7de218c2e'
PLC_COMMIT='29f1a70ee9f6f80a25946cac103b2f745e371334'
PLC_IMAGE="odp-plc-lab:${PLC_COMMIT:0:7}"
PLC_SOURCE="https://github.com/did-method-plc/did-method-plc.git#${PLC_COMMIT}"
# The container, network, volume and label names keep their original "alpha-safe" spelling: the installer, the
# seed tool and the checks recognise a lab by them, and they are never shown as the lab's name.
PDS_NAME='odp-spaces-alpha-safe-pds'
PLC_NAME='odp-spaces-alpha-safe-plc'
PG_NAME='odp-spaces-alpha-safe-pg'
BRIDGE_NAME='odp-spaces-alpha-safe-bridge'
PDS_VOLUME='odp-spaces-alpha-safe-data'
PG_VOLUME='odp-spaces-alpha-safe-pg-data'
NETWORK='odp-spaces-alpha-safe-net'
LABEL='org.opendatingprotocol.alpha-safe-lab=true'
PORT="${ODP_LAB_PORT:-${ODP_ALPHA_PORT:-31337}}"

usage() {
  cat <<'EOF'
Disposable, network-isolated Spaces lab (Spaces public beta PDS) for synthetic-data development only.

Usage: bash install/spaces-lab.sh start | status | smoke | seed | seed-check | exercise | stop | reset --confirm-discard-synthetic-data

Only the narrow HTTP bridge listens on 127.0.0.1. The PDS uses a local PLC
directory, and the internal network blocks all outbound traffic from the PDS.
EOF
}

need_docker() {
  command -v docker >/dev/null 2>&1 || { echo 'Docker is required.' >&2; return 1; }
  docker info >/dev/null 2>&1 || { echo 'Cannot reach Docker.' >&2; return 1; }
}

check_port() {
  if [[ ! "$PORT" =~ ^[0-9]+$ ]] || (( 10#$PORT < 1024 || 10#$PORT > 65535 )); then
    echo 'ODP_LAB_PORT must be a number from 1024 to 65535.' >&2
    return 1
  fi
}

exists() { docker inspect "$1" >/dev/null 2>&1; }

owned_container() {
  [[ "$(docker inspect --format '{{index .Config.Labels "org.opendatingprotocol.alpha-safe-lab"}}' "$1")" == 'true' ]] || {
    echo "Refusing a container that this lab does not own: $1" >&2; return 1;
  }
}

owned_volume() {
  [[ "$(docker volume inspect --format '{{index .Labels "org.opendatingprotocol.alpha-safe-lab"}}' "$1")" == 'true' ]] || {
    echo "Refusing a volume that this lab does not own: $1" >&2; return 1;
  }
}

owned_network() {
  [[ "$(docker network inspect --format '{{index .Labels "org.opendatingprotocol.alpha-safe-lab"}}' "$NETWORK")" == 'true' ]] || {
    echo "Refusing a network that this lab does not own: $NETWORK" >&2; return 1;
  }
  [[ "$(docker network inspect --format '{{.Internal}}' "$NETWORK")" == 'true' ]] || {
    echo 'Refusing a lab network with outbound access.' >&2; return 1;
  }
}

wait_pg() {
  for _ in {1..30}; do
    docker exec "$PG_NAME" pg_isready -U plc -d plc "$@" >/dev/null 2>&1 && return 0
    sleep 1
  done
  echo 'Local PLC database did not become ready.' >&2
  return 1
}

wait_pg_tcp() {
  # The temporary init server accepts Unix socket connections before TCP is ready.
  wait_pg -h "$PG_NAME" -p 5432 -t 1
}

wait_plc() {
  for _ in {1..30}; do
    docker exec "$PLC_NAME" node -e 'fetch("http://127.0.0.1:3000/_health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' >/dev/null 2>&1 && return 0
    sleep 1
  done
  echo 'Local PLC directory did not become ready.' >&2
  return 1
}

wait_pds() {
  for _ in {1..30}; do
    curl --silent --fail --max-time 2 "http://127.0.0.1:${PORT}/xrpc/_health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  echo 'The Spaces lab PDS did not become ready through the local bridge.' >&2
  return 1
}

start_existing() {
  for name in "$PG_NAME" "$PLC_NAME" "$PDS_NAME" "$BRIDGE_NAME"; do
    exists "$name" || return 1
    owned_container "$name" || return 1
  done
  owned_network || return 1
  for name in "$PG_VOLUME" "$PDS_VOLUME"; do
    docker volume inspect "$name" >/dev/null 2>&1 || return 1
    owned_volume "$name" || return 1
  done
  # Inspect the stopped containers before starting anything. A connected
  # outbound network or public PLC URL must never get a chance to run.
  python3 "$ROOT/tools/seed_demo.py" --check-config >/dev/null || return 1
  docker start "$PG_NAME" >/dev/null || return 1
  wait_pg_tcp || return 1
  docker start "$PLC_NAME" >/dev/null || return 1
  wait_plc || return 1
  docker start "$PDS_NAME" >/dev/null || return 1
  docker start "$BRIDGE_NAME" >/dev/null || return 1
  wait_pds || return 1
  echo "Started isolated Spaces lab at http://127.0.0.1:${PORT}/"
}

start() {
  need_docker
  check_port
  command -v openssl >/dev/null 2>&1 || { echo 'OpenSSL is required.' >&2; return 1; }
  command -v curl >/dev/null 2>&1 || { echo 'curl is required.' >&2; return 1; }
  if exists "$PDS_NAME" || exists "$PLC_NAME" || exists "$PG_NAME" || exists "$BRIDGE_NAME"; then
    start_existing || { echo 'Lab start refused; inspect its named resources before resetting.' >&2; return 1; }
    return
  fi
  if docker volume inspect "$PDS_VOLUME" >/dev/null 2>&1 || docker volume inspect "$PG_VOLUME" >/dev/null 2>&1 || docker network inspect "$NETWORK" >/dev/null 2>&1; then
    echo 'Lab data or network exists without all containers. Inspect before resetting.' >&2
    return 1
  fi
  docker pull "$PDS_IMAGE" >/dev/null
  docker pull "$PG_IMAGE" >/dev/null
  if ! docker image inspect "$PLC_IMAGE" >/dev/null 2>&1; then
    docker build --quiet --tag "$PLC_IMAGE" --file packages/server/Dockerfile "$PLC_SOURCE" >/dev/null
  fi
  docker network create --internal --label "$LABEL" "$NETWORK" >/dev/null
  docker volume create --label "$LABEL" "$PDS_VOLUME" >/dev/null
  docker volume create --label "$LABEL" "$PG_VOLUME" >/dev/null
  local pg_password db_creds
  pg_password="$(openssl rand -hex 24)"
  db_creds="{\"username\":\"plc\",\"password\":\"$pg_password\",\"host\":\"$PG_NAME\",\"port\":\"5432\",\"database\":\"plc\"}"
  docker run --detach --name "$PG_NAME" --label "$LABEL" --network "$NETWORK" \
    --volume "${PG_VOLUME}:/var/lib/postgresql/data" \
    --env POSTGRES_USER=plc --env "POSTGRES_PASSWORD=$pg_password" --env POSTGRES_DB=plc \
    "$PG_IMAGE" >/dev/null
  wait_pg_tcp
  docker run --detach --name "$PLC_NAME" --label "$LABEL" --network "$NETWORK" \
    --env "DB_CREDS_JSON=$db_creds" --env "DB_MIGRATE_CREDS_JSON=$db_creds" \
    --env ENABLE_MIGRATIONS=true --env OTEL_SDK_DISABLED=true --env PORT=3000 \
    "$PLC_IMAGE" >/dev/null
  wait_plc
  docker run --rm --network none --user root --volume "${PDS_VOLUME}:/pds" \
    --entrypoint sh "$PDS_IMAGE" -c 'chown 1000:1000 /pds && chmod 700 /pds' >/dev/null
  docker run --detach --name "$PDS_NAME" --label "$LABEL" --network "$NETWORK" --user 1000:1000 \
    --volume "${PDS_VOLUME}:/pds" \
    --env PDS_HOSTNAME=localhost --env PDS_DEV_MODE=true \
    --env "PDS_JWT_SECRET=$(openssl rand -hex 32)" \
    --env "PDS_ADMIN_PASSWORD=$(openssl rand -hex 32)" \
    --env "PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX=$(openssl rand -hex 32)" \
    --env PDS_DATA_DIRECTORY=/pds --env PDS_BLOBSTORE_DISK_LOCATION=/pds/blocks \
    --env PDS_BLOB_UPLOAD_LIMIT=16777216 \
    --env "PDS_DID_PLC_URL=http://${PLC_NAME}:3000" \
    --env PDS_CRAWLERS= --env PDS_INVITE_REQUIRED=true \
    --env PDS_SPACES_MIGRATION=enabled --env PDS_SPACES_MIGRATION_JITTER_WINDOW_MS=0 \
    "$PDS_IMAGE" >/dev/null
  docker run --detach --name "$BRIDGE_NAME" --label "$LABEL" --network bridge \
    --publish "127.0.0.1:${PORT}:3001" \
    --mount "type=bind,source=${ROOT}/install/lab-proxy.js,target=/proxy.js,readonly" \
    --entrypoint node "$PDS_IMAGE" /proxy.js >/dev/null
  docker network connect "$NETWORK" "$BRIDGE_NAME"
  python3 "$ROOT/tools/seed_demo.py" --check-config >/dev/null
  wait_pds
  echo "Started isolated Spaces lab at http://127.0.0.1:${PORT}/"
  echo 'The PDS uses a local PLC directory and cannot reach the public network.'
}

status() {
  need_docker
  for name in "$PG_NAME" "$PLC_NAME" "$PDS_NAME" "$BRIDGE_NAME"; do
    exists "$name" || { echo 'The safe Spaces lab is not installed.'; return 1; }
    owned_container "$name"
    docker inspect --format '{{.Name}}: {{.State.Status}}' "$name"
  done
  owned_network
  docker port "$BRIDGE_NAME" 3001/tcp 2>/dev/null || true
}

smoke() {
  need_docker
  check_port
  owned_network
  python3 "$ROOT/tools/seed_demo.py" --check-config >/dev/null
  wait_pg
  wait_plc
  wait_pds
  local health space_reply version
  health="$(curl --silent --show-error --fail --max-time 2 "http://127.0.0.1:${PORT}/xrpc/_health")"
  version="$(printf '%s' "$health" | python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])')" || { echo 'The PDS health answer has no version.' >&2; return 1; }
  echo "Spaces lab PDS version: ${version}"
  # The beta PDS does not advertise Spaces in describeServer; its Spaces methods answer a bad call by name.
  space_reply="$(curl --silent --show-error --max-time 2 "http://127.0.0.1:${PORT}/xrpc/com.atproto.space.getRepo")"
  [[ "$space_reply" == *'Invalid com.atproto.space.getRepo params'* ]] || { echo 'The Spaces endpoint is missing.' >&2; return 1; }
  docker exec "$PDS_NAME" node -e 'fetch("https://plc.directory",{signal:AbortSignal.timeout(3000)}).then(()=>process.exit(1)).catch(()=>process.exit(0))' || {
    echo 'PDS unexpectedly reached the public PLC directory.' >&2; return 1;
  }
  echo 'The Spaces lab and local PLC are ready; public PLC egress is blocked.'
}

stop() {
  need_docker
  for name in "$BRIDGE_NAME" "$PDS_NAME" "$PLC_NAME" "$PG_NAME"; do
    exists "$name" || continue
    owned_container "$name"
    docker stop "$name" >/dev/null
  done
  echo 'Stopped the safe Spaces lab. Synthetic data remains.'
}

reset() {
  need_docker
  # Verify every target before removing any of them.
  for name in "$BRIDGE_NAME" "$PDS_NAME" "$PLC_NAME" "$PG_NAME"; do
    exists "$name" && owned_container "$name"
  done
  for name in "$PDS_VOLUME" "$PG_VOLUME"; do
    docker volume inspect "$name" >/dev/null 2>&1 && owned_volume "$name"
  done
  docker network inspect "$NETWORK" >/dev/null 2>&1 && owned_network
  for name in "$BRIDGE_NAME" "$PDS_NAME" "$PLC_NAME" "$PG_NAME"; do
    exists "$name" && docker rm --force "$name" >/dev/null
  done
  for name in "$PDS_VOLUME" "$PG_VOLUME"; do
    docker volume inspect "$name" >/dev/null 2>&1 && docker volume rm "$name" >/dev/null
  done
  docker network inspect "$NETWORK" >/dev/null 2>&1 && docker network rm "$NETWORK" >/dev/null
  echo 'Removed only the labeled, safe lab resources and their synthetic data.'
}

case "${1:-}" in
  start) [[ "$#" -eq 1 ]] || { usage >&2; exit 2; }; start ;;
  status) [[ "$#" -eq 1 ]] || { usage >&2; exit 2; }; status ;;
  smoke) [[ "$#" -eq 1 ]] || { usage >&2; exit 2; }; smoke ;;
  seed) [[ "$#" -eq 1 ]] || { usage >&2; exit 2; }; python3 "$ROOT/tools/seed_demo.py" ;;
  seed-check) [[ "$#" -eq 1 ]] || { usage >&2; exit 2; }; python3 "$ROOT/tools/seed_demo.py" --check ;;
  exercise) [[ "$#" -eq 1 ]] || { usage >&2; exit 2; }; python3 "$ROOT/tools/seed_demo.py" --exercise ;;
  stop) [[ "$#" -eq 1 ]] || { usage >&2; exit 2; }; stop ;;
  reset)
    [[ "${2:-}" == '--confirm-discard-synthetic-data' && "$#" -eq 2 ]] || { usage >&2; exit 2; }
    reset ;;
  --help|-h) usage ;;
  *) usage >&2; exit 2 ;;
esac
