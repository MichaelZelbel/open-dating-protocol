#!/usr/bin/env bash
set -Eeuo pipefail

usage() {
  cat <<'USAGE'
Usage: bash deploy/cherry-seed/down.sh [--name NAME] [--keep-data]

Stops one Cherry Seed instance (default name "Cherry Seed") and removes its containers, network,
volumes (its database and files) and its state directory, secrets and certificate included.
It fails if anything of the instance is left. Built images stay; remove them with docker if you want.

  --keep-data   keep the volumes and the state directory (the secrets the volumes were made with), so that
                up.sh with the same name starts the instance again with its data
USAGE
}

name='Cherry Seed' keep_data=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --name) name="${2:?--name needs a value}"; shift 2 ;;
    --keep-data) keep_data=true; shift ;;
    *) usage >&2; exit 2 ;;
  esac
done

command -v docker >/dev/null || { echo 'Cherry Seed requires docker.' >&2; exit 1; }
command -v node >/dev/null || { echo 'Cherry Seed requires node.' >&2; exit 1; }
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
slug="$(node --input-type=module -e "import { slugOf } from '$here/lib.mjs'; console.log(slugOf(process.argv[1]))" "$name")"
state_dir="${XDG_STATE_HOME:-$HOME/.local/state}/cherry-seed/$slug"

source "$here/standalone-compose.sh"
project="$(standalone_project "$state_dir")"

# Everything Compose made for the instance carries its project label, so removal needs no copy of Compose's settings.
# --volumes also removes the anonymous volumes the images declare, which carry no label.
containers="$(docker ps -aq --filter "label=com.docker.compose.project=$project")"
[[ -z "$containers" ]] || docker rm --force --volumes $containers >/dev/null
networks="$(docker network ls -q --filter "label=com.docker.compose.project=$project")"
# A network may already be gone by the time Docker removes it.
[[ -z "$networks" ]] || docker network rm --force $networks >/dev/null
if [[ "$keep_data" != true ]]; then
  volumes="$(docker volume ls -q --filter "label=com.docker.compose.project=$project")"
  [[ -z "$volumes" ]] || docker volume rm $volumes >/dev/null
  [[ ! -d "$state_dir" ]] || rm -r -- "$state_dir"
  rmdir -- "$(dirname -- "$state_dir")" 2>/dev/null || true
fi

left="$({
  docker ps -aq --filter "label=com.docker.compose.project=$project"
  docker network ls -q --filter "label=com.docker.compose.project=$project"
  [[ "$keep_data" == true ]] || docker volume ls -q --filter "label=com.docker.compose.project=$project"
} | wc -l)"
if [[ "$left" -ne 0 || ( "$keep_data" != true && -e "$state_dir" ) ]]; then
  echo "Something of \"$name\" is still there; check docker ps -a, docker network ls and docker volume ls for $project." >&2
  exit 1
fi
if [[ "$keep_data" == true ]]; then
  echo "Cherry Seed \"$name\" is stopped; its data is kept (up.sh --name \"$name\" starts it again)."
else
  echo "Cherry Seed \"$name\" is gone."
fi
