#!/usr/bin/env bash
. "$(dirname -- "$0")/platform-check.sh"
set -Eeuo pipefail

usage() {
  cat <<'USAGE'
Usage: bash deploy/cherry-seed/down.sh [--name NAME] [--keep-data]

Stops one Cherry Seed instance (default name "Cherry Seed") and removes its containers and network.
WITHOUT --keep-data IT ALSO DELETES, WITHOUT ASKING, the volumes (its database and files) and its state
directory, secrets and certificate included. It fails if anything of the instance is left, and says so
when it finds nothing of the instance. Built images stay; remove them with docker if you want.
Needs Linux or WSL and bash 4.4 or newer.

  --keep-data   keep the volumes and the state directory (the secrets the volumes were made with), so that
                up.sh with the same name starts the instance again with its data
  --force-installed
                work on an instance although a server installation of that name exists (see below)

An app that deploy/self-host/install-cherry-seed.sh installed (it has a systemd service
cherry-seed-<slug>.service, and real members) is not touched by this script unless --force-installed is given.
The Remove steps in deploy/self-host/README.md delete that service file first.
The state directory is ${XDG_STATE_HOME:-~/.local/state}/cherry-seed/<slug>; XDG_STATE_HOME chooses another one.
USAGE
}

name='Cherry Seed' keep_data=false force_installed=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --name) name="${2:?--name needs a value}"; shift 2 ;;
    --keep-data) keep_data=true; shift ;;
    --force-installed) force_installed=true; shift ;;
    *) usage >&2; exit 2 ;;
  esac
done

command -v docker >/dev/null || { echo 'Cherry Seed requires docker.' >&2; exit 1; }
command -v node >/dev/null || { echo 'Cherry Seed requires node.' >&2; exit 1; }
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
slug="$(node --input-type=module -e "import { slugOf } from '$here/lib.mjs'; console.log(slugOf(process.argv[1]))" "$name")"
project="cherry-seed-$slug"
state_dir="${XDG_STATE_HOME:-$HOME/.local/state}/cherry-seed/$slug"

unit_file="${CS_SYSTEMD_DIR:-/etc/systemd/system}/cherry-seed-$slug.service"
if [[ -e "$unit_file" && "$force_installed" != true ]]; then
  echo "\"$name\" is an app installed on this server (the service $(basename "$unit_file") exists) and it has real members. Nothing was removed. To remove it, follow the Remove steps in deploy/self-host/README.md; --force-installed works on it from here anyway." >&2
  exit 1
fi

# Is the state directory there, absent, or out of reach (no permission, or a path that runs through a file)?
state_error="$(LC_ALL=C stat -- "$state_dir" 2>&1 >/dev/null || true)"
state_present=false
[[ -d "$state_dir" ]] && state_present=true
if [[ "$state_present" != true && -n "$state_error" && "$state_error" != *'No such file or directory'* ]]; then
  echo "Cherry Seed cannot look into $state_dir, where the instance \"$name\" keeps its secrets (${state_error##*: }). Set XDG_STATE_HOME to the folder the instance was started with, or fix the permissions of that folder." >&2
  state_unreachable=true
else
  state_unreachable=false
fi

# Everything Compose made for the instance carries its project label, so removal needs no copy of Compose's settings.
# --volumes also removes the anonymous volumes the images declare, which carry no label.
containers="$(docker ps -aq --filter "label=com.docker.compose.project=$project")"
networks="$(docker network ls -q --filter "label=com.docker.compose.project=$project")"
volumes_found="$(docker volume ls -q --filter "label=com.docker.compose.project=$project")"
if [[ -z "$containers$networks$volumes_found" && "$state_present" != true ]]; then
  echo "Nothing of \"$name\" was found: no container, network or volume of the project $project, and no state directory $state_dir. Nothing was removed. If it was started with another name or another XDG_STATE_HOME, say so here." >&2
  exit 1
fi
[[ -z "$containers" ]] || docker rm --force --volumes $containers >/dev/null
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
if [[ "$state_unreachable" == true && "$keep_data" != true ]]; then
  echo "The containers, networks and volumes of \"$name\" are removed, but its state directory could not be reached, so its secrets may still be there." >&2
  exit 1
fi
if [[ "$keep_data" == true ]]; then
  echo "Cherry Seed \"$name\" is stopped; its data is kept (up.sh --name \"$name\" starts it again)."
else
  echo "Cherry Seed \"$name\" is gone."
fi
