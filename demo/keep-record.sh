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
