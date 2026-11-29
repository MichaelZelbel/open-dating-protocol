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
  local marker="$1" scratch="$2" work_line project_line
  [[ -f "$marker" && ! -L "$marker" && -O "$marker" ]] || return 1
  exec {legacy_lock}<"$marker"
  flock --exclusive --wait 30 "$legacy_lock" || return 1
  [[ "$marker" -ef "/proc/$$/fd/$legacy_lock" ]] || return 1
  {
    IFS= read -r work_line && IFS= read -r project_line
  } < "$marker" || return 1
  project="${project_line#project=}"
  [[ "$project_line" == "project=$project" && "$project" =~ ^odp-two-homes-[0-9a-f]{12}$ ]] || return 1
  legacy_marker_id="$(stat -Lc '%d:%i:%z' -- "/proc/$$/fd/$legacy_lock")" || return 1
  legacy_journal="$keep_dir/legacy-${project##*-}"
  if [[ -e "$legacy_journal" || -L "$legacy_journal" ]]; then
    [[ -f "$legacy_journal" && ! -L "$legacy_journal" && -O "$legacy_journal" ]] || return 1
    mapfile -d '' -t legacy_proof < "$legacy_journal" || return 1
    [[ ${#legacy_proof[@]} -gt 4 && "${legacy_proof[0]}" == "$legacy_marker_id" ]] || return 1
    engine="${legacy_proof[1]}"
    legacy_work_id="${legacy_proof[2]}"
    legacy_work_matches "$marker" "$scratch" "${legacy_proof[3]}" || return 1
    if [[ -e "$work" ]]; then
      [[ "$(stat -c '%d:%i' -- "$work")" == "$legacy_work_id" ]] || return 1
    fi
    return 0
  fi
  local candidate
  for candidate in "$scratch"/odp-two-homes.????????; do
    [[ -d "$candidate" ]] || continue
    legacy_work_matches "$marker" "$scratch" "$candidate" || continue
    legacy_work_id="$(stat -c '%d:%i' -- "$work")" || return 1
    return 0
  done
  return 1
}

legacy_work_matches() {
  local marker="$1" scratch="$2" candidate="$3"
  [[ "$candidate" == "$scratch"/odp-two-homes.???????? &&
    "${candidate##*/}" == odp-two-homes.???????? && ! -L "$candidate" &&
    ( ! -e "$candidate" || ( -d "$candidate" && -O "$candidate" ) ) ]] &&
    cmp -s "$marker" <(printf 'work=%q\nproject=%q\n' "$candidate" "$project") &&
    canonical_path work -m -- "$candidate" || return 1
  legacy_candidate="$candidate"
}

save_legacy_proof() (
  umask 077
  local pending
  pending="$(mktemp -- "$legacy_journal.XXXXXXXX")" || return 1
  trap 'rm -f -- "$pending"' EXIT
  printf '%s\0' "$legacy_marker_id" "$engine" "$legacy_work_id" "$legacy_candidate" "$@" > "$pending" &&
    mv -T -- "$pending" "$legacy_journal"
)

legacy_scratch_has_identity() {
  [[ ! -L "$work" && "$(stat -c '%d:%i' -- "$work")" == "$legacy_work_id" ]]
}
