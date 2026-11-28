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
project="cherry-seed-$slug"
state_dir="${XDG_STATE_HOME:-$HOME/.local/state}/cherry-seed/$slug"

# Re-list by project after each removal attempt. A concurrent removal can make a batch
# fail even though its resources are disappearing.
filter="label=com.docker.compose.project=$project"
remove_owned() {
  local -a list remove ids
  case "$1" in
    containers) list=(ps -aq --no-trunc); remove=(rm --force --volumes) ;;
    networks) list=(network ls -q --no-trunc); remove=(network rm --force) ;;
    volumes) list=(volume ls -q); remove=(volume rm) ;;
  esac

  local owned error='' attempt
  for (( attempt = 0; attempt <= 5; attempt++ )); do
    owned="$(docker "${list[@]}" --filter "$filter")" || return 1
    [[ -n "$owned" ]] || return 0
    if (( attempt == 5 )); then
      if [[ -n "$error" ]]; then printf '%s\n' "$error" >&2; fi
      printf 'Project %s still has %s:\n%s\n' "$project" "$1" "$owned" >&2
      return 1
    fi
    mapfile -t ids <<< "$owned"
    if ! error="$(docker "${remove[@]}" "${ids[@]}" 2>&1 >/dev/null)"; then
      sleep 0.25
    fi
  done
}

status=0
remove_owned containers || status=1
remove_owned networks || status=1
if [[ "$keep_data" != true ]]; then
  remove_owned volumes || status=1
  # Keep the instance settings available for a retry if Docker teardown is incomplete.
  if (( status == 0 )); then
    rm -rf -- "$state_dir" || status=1
    rmdir -- "$(dirname -- "$state_dir")" 2>/dev/null || true
  fi
fi

if (( status != 0 )); then
  echo "Could not remove all resources for \"$name\" ($project)." >&2
  exit "$status"
fi
if [[ "$keep_data" == true ]]; then
  echo "Cherry Seed \"$name\" is stopped; its data is kept (up.sh --name \"$name\" starts it again)."
else
  echo "Cherry Seed \"$name\" is gone."
fi
