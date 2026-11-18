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
# Older archives predate the fictional examples and stay valid without them.
if grep -q '^examples/' "$listing"; then
  grep -qx 'examples/state.json' "$listing" || {
    echo 'Backup holds example documents but no example credential state.' >&2; exit 1; }
  grep -Eq '^examples/did/[^/]+/did\.json$' "$listing" || {
    echo 'Backup holds example credential state but no published example document.' >&2; exit 1; }
fi
# A home that is another home's standby: copies without the attestation key and
# database are not a recoverable standby (a restored service would invent a new key).
if grep -q '^standby/' "$listing"; then
  grep -qx 'standby/attestation-key.json' "$listing" && grep -qx 'standby/standby.sqlite' "$listing" || {
    echo 'Backup holds standby data but not its attestation key and database.' >&2; exit 1; }
fi
if grep -Eq '(^/|(^|/)\.\.(/|$))' "$listing"; then
  echo 'Backup contains an unsafe path.' >&2
  exit 1
fi

temporary="$(mktemp -d /var/lib/open-dating-protocol/restore-check.XXXXXX)"
tar -xzf "$archive" -C "$temporary" --no-same-owner
python3 - "$temporary" <<'PY'
import json
from pathlib import Path
import re
import sqlite3
import sys

restored = Path(sys.argv[1])
databases = list(restored.rglob('*.sqlite'))
if not databases:
    raise SystemExit('Backup contains no PDS SQLite databases.')
for database in databases:
    with sqlite3.connect(f'file:{database}?mode=ro', uri=True) as connection:
        result = connection.execute('PRAGMA quick_check').fetchone()
        if result != ('ok',):
            raise SystemExit(f'SQLite check failed for {database.name}.')
print(f'Backup restored to a temporary directory; {len(databases)} SQLite database(s) passed quick_check.')

# A home without the optional fictional examples has nothing to check here.
examples = restored / 'examples'
if examples.is_dir():
    state_file = examples / 'state.json'
    if not state_file.is_file():
        raise SystemExit('Backup holds example documents but no example credential state.')
    state = json.loads(state_file.read_text(encoding='utf-8'))
    accounts = state.get('accounts') or []
    if state.get('version') != 1 or len(accounts) != 10:
        raise SystemExit('Example credential state in the backup is not a complete set of ten.')
    for account in accounts:
        handle = account.get('handle') or ''
        if not re.fullmatch(r'demo-(0[1-9]|10)\.[a-z0-9.-]+', handle):
            raise SystemExit('Example credential state names an unexpected handle.')
        if not account.get('password') or not account.get('initialPrivateKeyHex'):
            raise SystemExit(f'Example {handle} has no password or signing key in the backup.')
        if not (examples / 'did' / handle / 'did.json').is_file():
            raise SystemExit(f'Example {handle} has no published did:web document in the backup.')
    print(f'{len(accounts)} fictional example identities kept their credentials and did:web documents.')
PY
