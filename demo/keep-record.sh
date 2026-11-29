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

# Decode the two forms Bash %q writes for a nonempty path. Use bytes because
# printable non-ASCII characters may be literal or octal depending on LC_CTYPE.
decode_legacy_keep_record() {
  python3 - "$1" <<'PY'
import re
import sys
from pathlib import Path

record = re.fullmatch(
    rb"work=([^\n]+)\nproject=(odp-two-homes-[0-9a-f]{12})\n",
    Path(sys.argv[1]).read_bytes(),
)
if record is None:
    sys.exit(1)
quoted, project = record.groups()

if quoted.startswith(b"$'") and quoted.endswith(b"'"):
    value = quoted[2:-1]
    escapes = {
        b"a": b"\a", b"b": b"\b", b"E": b"\x1b", b"f": b"\f",
        b"n": b"\n", b"r": b"\r", b"t": b"\t", b"v": b"\v",
        b"\\": b"\\", b"'": b"'",
    }
    escape = rb"\\([0-3][0-7]{2}|[abEfnrtv\\'])"
    if not re.fullmatch(rb"(?:[^\\'\x00-\x1f\x7f]|" + escape + rb")+", value):
        sys.exit(1)

    def unescape(match):
        code = match[1]
        return bytes([int(code, 8)]) if len(code) == 3 else escapes[code]

    work = re.sub(escape, unescape, value)
else:
    if not re.fullmatch(rb"""(?:[^\\'"$\x60&;|<>() \x00-\x1f\x7f]|\\[ -~])+""", quoted):
        sys.exit(1)
    work = re.sub(rb"\\(.)", rb"\1", quoted)

if b"\0" in work:
    sys.exit(1)
sys.stdout.buffer.write(work + b"\0" + project + b"\0")
PY
}

read_legacy_keep_record() {
  local marker="$1" scratch="$2" candidate locked_marker scratch_journal directory_owner directory_mode
  exec {legacy_scratch_fd}<"$scratch" || return 1
  local pinned_scratch="/proc/$$/fd/$legacy_scratch_fd"
  [[ -d "$pinned_scratch" ]] || return 1
  marker="$pinned_scratch/${marker##*/}"
  legacy_marker_path="$marker"
  [[ -f "$marker" && ! -L "$marker" && -O "$marker" ]] || return 1
  exec {legacy_lock}<"$marker"
  flock --exclusive --wait 30 "$legacy_lock" || return 1
  locked_marker="/proc/$$/fd/$legacy_lock"
  [[ -f "$locked_marker" && -O "$locked_marker" && ! -L "$marker" && "$marker" -ef "$locked_marker" ]] || return 1
  legacy_marker_id="$(stat -Lc '%d:%i:%z' -- "$locked_marker")" || return 1
  {
    IFS= read -r -d '' candidate && IFS= read -r -d '' project
  } < <(decode_legacy_keep_record "$locked_marker") || return 1
  legacy_journal="$keep_dir/legacy-${project##*-}"
  scratch_journal="$marker.${project##*-}.proof"
  if [[ -e "$scratch_journal" || -L "$scratch_journal" ]]; then
    # Keep using the same proof after an interrupted stop, even if state
    # becomes writable between attempts.
    [[ ! -e "$legacy_journal" && ! -L "$legacy_journal" ]] || return 1
    legacy_journal="$scratch_journal"
  elif [[ ! -e "$legacy_journal" && ! -L "$legacy_journal" && ! -w "$keep_dir" ]]; then
    legacy_journal="$scratch_journal"
  fi
  if [[ "$legacy_journal" == "$scratch_journal" ]]; then
    # A stable directory descriptor prevents path substitution. Only its owner
    # or the proof owner may replace journal entries, including in sticky /tmp.
    read -r directory_owner directory_mode < <(stat -Lc '%u %a' -- "$pinned_scratch") || return 1
    [[ "$directory_owner" == 0 || "$directory_owner" == "$EUID" ]] || return 1
    (( (8#$directory_mode & 0022) == 0 || (8#$directory_mode & 01000) != 0 )) || return 1
  fi
  if [[ -e "$legacy_journal" || -L "$legacy_journal" ]]; then
    [[ -f "$legacy_journal" && ! -L "$legacy_journal" && -O "$legacy_journal" ]] || return 1
    mapfile -d '' -t legacy_proof < "$legacy_journal" || return 1
    [[ ${#legacy_proof[@]} -gt 4 && "${legacy_proof[0]}" == "$legacy_marker_id" ]] || return 1
    engine="${legacy_proof[1]}"
    legacy_work_id="${legacy_proof[2]}"
    [[ "$candidate" == "${legacy_proof[3]}" ]] && legacy_work_matches "$scratch" "$candidate" || return 1
    if [[ -e "$work" ]]; then
      [[ "$(stat -c '%d:%i' -- "$work")" == "$legacy_work_id" ]] || return 1
    fi
    return 0
  fi
  [[ -d "$candidate" ]] && legacy_work_matches "$scratch" "$candidate" || return 1
  legacy_work_id="$(stat -c '%d:%i' -- "$work")"
}

legacy_work_matches() {
  local scratch="$1" candidate="$2"
  [[ "$candidate" == "$scratch"/odp-two-homes.???????? &&
    "${candidate##*/}" == odp-two-homes.???????? && ! -L "$candidate" &&
    ( ! -e "$candidate" || ( -d "$candidate" && -O "$candidate" ) ) ]] &&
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
