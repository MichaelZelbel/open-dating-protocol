#!/usr/bin/env bash
set -Eeuo pipefail

# A disposable, synthetic-data-only Spaces alpha PDS. No Caddy, DNS, or real accounts.
# Pin the digest because the alpha tag changes and may not migrate cleanly.
IMAGE='ghcr.io/bluesky-social/atproto@sha256:70073bb96e55cfd967af0a10fcade42f0c85c1c372c81a61ee3f32601d14a741'
NAME='odp-spaces-alpha-lab'
VOLUME='odp-spaces-alpha-lab-data'
NETWORK='odp-spaces-alpha-lab-net'
LABEL='org.opendatingprotocol.alpha-lab=true'
PORT="${ODP_ALPHA_PORT:-31337}"

usage() {
  cat <<'EOF'
Disposable Spaces alpha PDS for synthetic-data development only.

Usage: bash install/spaces-alpha-lab.sh start | status | smoke | stop | reset --confirm-discard-synthetic-data

The container uses a private Docker network and listens only on 127.0.0.1.
It does not modify Caddy, use ports 80/443, or migrate an existing PDS.
Do not use real accounts or personal dating data. Alpha data is discarded at reset.
EOF
}

need_docker() {
  command -v docker >/dev/null 2>&1 || { echo 'Docker is required.' >&2; return 1; }
  docker info >/dev/null 2>&1 || { echo 'Cannot reach Docker. Run as a user with Docker access.' >&2; return 1; }
}

check_port() {
  if [[ ! "$PORT" =~ ^[0-9]+$ ]] || (( 10#$PORT < 1024 || 10#$PORT > 65535 )); then
    echo 'ODP_ALPHA_PORT must be a number from 1024 to 65535.' >&2
    return 1
  fi
}

exists() {
  docker inspect "$NAME" >/dev/null 2>&1
}

owned_container() {
  if [[ "$(docker inspect --format '{{index .Config.Labels "org.opendatingprotocol.alpha-lab"}}' "$NAME")" != 'true' ]]; then
    echo 'A container with this name exists but does not belong to this lab.' >&2
    return 1
  fi
}

start() {
  need_docker
  check_port
  if exists; then
    owned_container
    if [[ "$(docker inspect --format '{{.State.Running}}' "$NAME")" == 'true' ]]; then
      echo 'Spaces alpha lab is already running.'
    else
      docker start "$NAME" >/dev/null
      echo 'Started the existing Spaces alpha lab.'
    fi
    return
  fi
  if docker volume inspect "$VOLUME" >/dev/null 2>&1 || docker network inspect "$NETWORK" >/dev/null 2>&1; then
    echo 'Lab data or network exists without its container. Inspect it before resetting; no new secrets were generated.' >&2
    return 1
  fi
  command -v openssl >/dev/null 2>&1 || { echo 'OpenSSL is required for test secrets.' >&2; return 1; }
  docker pull "$IMAGE" >/dev/null
  docker volume create --label "$LABEL" "$VOLUME" >/dev/null
  docker network create --label "$LABEL" "$NETWORK" >/dev/null
  # The upstream image runs as uid 1000; Docker creates a new volume as root.
  docker run --rm --network none --user root --volume "${VOLUME}:/pds" \
    --entrypoint sh "$IMAGE" -c 'chown 1000:1000 /pds && chmod 700 /pds' >/dev/null
  if ! docker run --detach --name "$NAME" \
      --label "$LABEL" --network "$NETWORK" \
      --publish "127.0.0.1:${PORT}:3000" \
      --volume "${VOLUME}:/pds" \
      --env PDS_HOSTNAME=localhost \
      --env PDS_DEV_MODE=true \
      --env "PDS_JWT_SECRET=$(openssl rand -hex 32)" \
      --env "PDS_ADMIN_PASSWORD=$(openssl rand -hex 32)" \
      --env "PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX=$(openssl rand -hex 32)" \
      --env PDS_DATA_DIRECTORY=/pds \
      --env PDS_BLOBSTORE_DISK_LOCATION=/pds/blocks \
      --env PDS_CRAWLERS= \
      --env PDS_INVITE_REQUIRED=true \
      "$IMAGE" >/dev/null; then
    docker rm --force "$NAME" >/dev/null 2>&1 || true
    docker volume rm "$VOLUME" >/dev/null 2>&1 || true
    docker network rm "$NETWORK" >/dev/null 2>&1 || true
    echo 'The Spaces alpha lab did not start; its new test resources were removed.' >&2
    return 1
  fi
  echo "Started isolated Spaces alpha PDS at http://127.0.0.1:${PORT}/"
  echo 'Only synthetic test accounts and data belong here.'
}

status() {
  need_docker
  if ! exists; then
    echo 'Spaces alpha lab is not installed.'
    return 1
  fi
  owned_container
  docker inspect --format 'State: {{.State.Status}}; image: {{.Config.Image}}' "$NAME"
  docker port "$NAME" 3000/tcp 2>/dev/null || true
}

smoke() {
  need_docker
  check_port
  if ! exists; then
    echo 'Start the Spaces alpha lab first.' >&2
    return 1
  fi
  owned_container
  command -v curl >/dev/null 2>&1 || { echo 'curl is required.' >&2; return 1; }
  local result='' ready=0 space_reply=''
  for _ in {1..30}; do
    if result="$(curl --silent --show-error --fail --max-time 2 "http://127.0.0.1:${PORT}/xrpc/_health" 2>/dev/null)"; then
      ready=1
      break
    fi
    sleep 1
  done
  if [[ "$ready" -ne 1 ]]; then
    echo 'PDS health endpoint did not become ready. Inspect container logs.' >&2
    return 1
  fi
  printf 'PDS health: %s\n' "$result"
  space_reply="$(curl --silent --show-error --max-time 2 "http://127.0.0.1:${PORT}/xrpc/com.atproto.space.getRepo")"
  if [[ "$space_reply" != *'Invalid com.atproto.space.getRepo params'* ]]; then
    echo 'Spaces endpoint did not return its expected parameter check.' >&2
    return 1
  fi
  echo 'Spaces getRepo endpoint is present and validates requests.'
}

stop() {
  need_docker
  if ! exists; then
    echo 'Spaces alpha lab is not installed.' >&2
    return 1
  fi
  owned_container
  docker stop "$NAME" >/dev/null
  echo 'Stopped Spaces alpha lab. Test data remains in its named Docker volume.'
}

reset() {
  need_docker
  if exists; then
    owned_container
    docker rm --force "$NAME" >/dev/null
  fi
  if docker volume inspect "$VOLUME" >/dev/null 2>&1; then
    [[ "$(docker volume inspect --format '{{index .Labels "org.opendatingprotocol.alpha-lab"}}' "$VOLUME")" == 'true' ]] || { echo 'Volume name belongs to another project.' >&2; return 1; }
    docker volume rm "$VOLUME" >/dev/null
  fi
  if docker network inspect "$NETWORK" >/dev/null 2>&1; then
    [[ "$(docker network inspect --format '{{index .Labels "org.opendatingprotocol.alpha-lab"}}' "$NETWORK")" == 'true' ]] || { echo 'Network name belongs to another project.' >&2; return 1; }
    docker network rm "$NETWORK" >/dev/null
  fi
  echo 'Removed the disposable Spaces alpha lab and its synthetic data.'
}

case "${1:-}" in
  start) [[ "$#" -eq 1 ]] || { usage >&2; exit 2; }; start ;;
  status) [[ "$#" -eq 1 ]] || { usage >&2; exit 2; }; status ;;
  smoke) [[ "$#" -eq 1 ]] || { usage >&2; exit 2; }; smoke ;;
  stop) [[ "$#" -eq 1 ]] || { usage >&2; exit 2; }; stop ;;
  reset)
    [[ "${2:-}" == '--confirm-discard-synthetic-data' && "$#" -eq 2 ]] || { usage >&2; exit 2; }
    reset
    ;;
  --help|-h) usage ;;
  *) usage >&2; exit 2 ;;
esac
