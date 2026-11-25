#!/usr/bin/env bash
set -Eeuo pipefail

usage() {
  cat <<'USAGE'
Usage: bash deploy/cherry-seed/down.sh [--name NAME]

Stops one Cherry Seed instance (default name "Cherry Seed") and removes its containers, network,
volumes (its database and files) and its state directory, secrets and certificate included.
It fails if anything of the instance is left. Built images stay; remove them with docker if you want.
USAGE
}

name='Cherry Seed'
while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --name) name="${2:?--name needs a value}"; shift 2 ;;
    *) usage >&2; exit 2 ;;
  esac
done

command -v docker >/dev/null || { echo 'Cherry Seed requires docker.' >&2; exit 1; }
command -v node >/dev/null || { echo 'Cherry Seed requires node.' >&2; exit 1; }
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
slug="$(node --input-type=module -e "import { slugOf } from '$here/lib.mjs'; console.log(slugOf(process.argv[1]))" "$name")"
project="cherry-seed-$slug"
state_dir="${XDG_STATE_HOME:-$HOME/.local/state}/cherry-seed/$slug"

# compose.yaml reads these only to be parsed; down needs no real value.
export CS_STATE_DIR="$state_dir" CS_API_PORT=1 CS_APP_PORT=1 CS_SLUG="$slug" CS_API_URL=- CS_APP_URL=- CS_NAME=- \
  POSTGRES_PASSWORD=- JWT_SECRET=- ANON_KEY=- SERVICE_ROLE_KEY=- CS_PLC_PG_PASSWORD=- CS_PDS_JWT_SECRET=- \
  CS_PDS_ADMIN_PASSWORD=- CS_PDS_PLC_KEY=- CS_SPACE_PASSWORD=- CS_APP_ID=-
docker compose --progress quiet --project-name "$project" --file "$here/compose.yaml" --profile home \
  down --volumes --remove-orphans >/dev/null

[[ ! -d "$state_dir" ]] || rm -r -- "$state_dir"
rmdir -- "$(dirname -- "$state_dir")" 2>/dev/null || true

left="$({
  docker ps -aq --filter "label=com.docker.compose.project=$project"
  docker network ls -q --filter "label=com.docker.compose.project=$project"
  docker volume ls -q --filter "label=com.docker.compose.project=$project"
} | wc -l)"
if [[ "$left" -ne 0 || -e "$state_dir" ]]; then
  echo "Something of \"$name\" is still there; check docker ps -a, docker network ls and docker volume ls for $project." >&2
  exit 1
fi
echo "Cherry Seed \"$name\" is gone."
