standalone_setting() { sed -n "s/^$2='\(.*\)'$/\1/p" "$1"; }

standalone_compose() {
  local dir="$1" env_file="$2" state_dir="${2%/*}"
  compose=(docker compose --progress quiet --project-name "cherry-seed-${state_dir##*/}" --file "$dir/compose.yaml" --env-file "$env_file")
  saved_home="$(standalone_setting "$env_file" CS_WITH_HOME)" || return
  if [[ "$saved_home" == true ]]; then
    compose+=(--profile home)
  fi
}
