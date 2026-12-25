#!/usr/bin/env bash

# Read a single value without sourcing the file or putting it in a process argument.
read_secret_file() (
  local option="$1" path="$2" value descriptor
  local LC_ALL=C
  descriptor="/proc/$BASHPID/fd/9"
  if [[ ! -f "$path" || -L "$path" ]] || ! { exec 9<"$path"; } 2>/dev/null ||
     [[ ! -f "$descriptor" || "$(stat -Lc '%u:%a' -- "$descriptor" 2>/dev/null)" != 0:600 ]]; then
    printf '%s needs a readable, root-owned regular file with mode 600.\n' "$option" >&2
    exit 2
  fi

  # A nonempty read ending at EOF is expected. A NUL or hitting the size limit is an error.
  if IFS= read -r -d '' -n 16385 value <&9; then
    printf '%s needs one nonempty text line.\n' "$option" >&2
    exit 2
  fi
  value="${value%$'\n'}"
  if [[ -z "${value//[[:space:]]/}" || "$value" == *[[:cntrl:]]* ]]; then
    printf '%s needs one nonempty text line.\n' "$option" >&2
    exit 2
  fi
  printf '%s' "$value"
)
