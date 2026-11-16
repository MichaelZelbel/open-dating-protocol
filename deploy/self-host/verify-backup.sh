#!/usr/bin/env bash
set -Eeuo pipefail

if [[ "$#" -ne 1 || ! -f "$1" || "$1" != *.tar.gz ]]; then
  echo 'Usage: sudo verify-backup.sh /var/backups/open-dating-protocol/odp-pds-YYYYMMDDTHHMMSSZ.tar.gz' >&2
  exit 2
fi
archive="$(realpath -- "$1")"
checksum="$archive.sha256"
[[ -f "$checksum" ]] || { echo 'Backup checksum file is missing.' >&2; exit 1; }
(cd "$(dirname "$archive")" && sha256sum --check --status "$(basename "$checksum")") || { echo 'Backup checksum failed.' >&2; exit 1; }

listing="$(mktemp)"
temporary=''
cleanup() {
  rm -f -- "$listing"
  if [[ -n "$temporary" && "$temporary" == /var/lib/open-dating-protocol/restore-check.* ]]; then
    rm -rf -- "$temporary"
  fi
}
trap cleanup EXIT

tar -tzf "$archive" >"$listing"
if grep -qx 'open-dating-protocol/pds.env' "$listing"; then
  grep -qx 'open-dating-protocol/deploy.env' "$listing"
  grep -qx 'open-dating-protocol/authority.env' "$listing"
  grep -qx 'open-dating-protocol/admission.env' "$listing"
  grep -q '^admission/' "$listing"
else
  # Check pre-admission archives too; the restore path remains readable.
  grep -qx 'pds.env' "$listing"
  grep -qx 'deploy.env' "$listing"
fi
grep -q '^pds/' "$listing"
if grep -Eq '(^/|(^|/)\.\.(/|$))' "$listing"; then
  echo 'Backup contains an unsafe path.' >&2
  exit 1
fi

temporary="$(mktemp -d /var/lib/open-dating-protocol/restore-check.XXXXXX)"
tar -xzf "$archive" -C "$temporary" --no-same-owner
python3 - "$temporary" <<'PY'
from pathlib import Path
import sqlite3
import sys

databases = list(Path(sys.argv[1]).rglob('*.sqlite'))
if not databases:
    raise SystemExit('Backup contains no PDS SQLite databases.')
for database in databases:
    with sqlite3.connect(f'file:{database}?mode=ro', uri=True) as connection:
        result = connection.execute('PRAGMA quick_check').fetchone()
        if result != ('ok',):
            raise SystemExit(f'SQLite check failed for {database.name}.')
print(f'Backup restored to a temporary directory; {len(databases)} SQLite database(s) passed quick_check.')
PY
