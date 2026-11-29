# The NUL-delimited record and its query output preserve filesystem pathname bytes.
canonical_path() {
  IFS= read -r -d '' "$1" < <(realpath -z "${@:2}")
}

write_keep_record() {
  printf '%s\0' "$2" "$3" "$4" "$5" > "$1"
}

read_keep_record() {
  local record="$1" state_root="$2" recorded_root canonical_work trailing
  [[ -e "$record" || -L "$record" ]] || return 2
  [[ -f "$record" && ! -L "$record" ]] || return 1
  {
    IFS= read -r -d '' recorded_root &&
      IFS= read -r -d '' project &&
      IFS= read -r -d '' work &&
      IFS= read -r -d '' engine &&
      ! IFS= read -r -d '' trailing && [[ -z "$trailing" ]]
  } < "$record" || return 1
  [[ "$recorded_root" == "$state_root" &&
    "$project" =~ ^odp-two-homes-[0-9a-f]{12}$ &&
    -n "$engine" &&
    "${work##*/}" == "odp-two-homes.${project##*-}" &&
    "$work" == /* && ! -L "$work" ]] &&
    canonical_path canonical_work -m -- "$work" &&
    [[ "$canonical_work" == "$work" &&
      ( ! -e "$work" || ( -d "$work" && -O "$work" ) ) ]]
}

# Main wrote two Bash %q assignments. Match that exact format without executing the file.
read_legacy_keep_record() {
  local marker="$1" scratch="$2" candidate canonical_work work_line project_line
  [[ -f "$marker" && ! -L "$marker" && -O "$marker" ]] || return 1
  exec {legacy_lock}<"$marker"
  flock --exclusive --wait 30 "$legacy_lock" || return 1
  [[ "$marker" -ef "/proc/$$/fd/$legacy_lock" ]] || return 1
  {
    IFS= read -r work_line && IFS= read -r project_line
  } < "$marker" || return 1
  project="${project_line#project=}"
  [[ "$project_line" == "project=$project" && "$project" =~ ^odp-two-homes-[0-9a-f]{12}$ ]] || return 1
  for candidate in "$scratch"/odp-two-homes.????????; do
    [[ -d "$candidate" && ! -L "$candidate" && -O "$candidate" ]] || continue
    cmp -s "$marker" <(printf 'work=%q\nproject=%q\n' "$candidate" "$project") || continue
    canonical_path canonical_work -- "$candidate" || return 1
    work="$canonical_work"
    return 0
  done
  return 1
}
