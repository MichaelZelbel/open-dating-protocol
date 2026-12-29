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
# need REGEX NAME: the archive holds it, or the check ends with a sentence that names what is missing.
need() {
  grep -q "$1" "$listing" || { echo "This backup is not complete: it has no $2. Do not rely on it; run backup.sh again and check the new one." >&2; exit 1; }
}
if grep -qx 'open-dating-protocol/pds.env' "$listing"; then
  need '^open-dating-protocol/deploy\.env$' open-dating-protocol/deploy.env
  # A home made by install.sh alone has a PDS and neither a Space authority nor an account service. The account
  # service needs all of its parts, and the authority.
  if grep -q -e '^open-dating-protocol/admission\.env$' -e '^admission/' "$listing"; then
    need '^open-dating-protocol/authority\.env$' open-dating-protocol/authority.env
    need '^open-dating-protocol/admission\.env$' open-dating-protocol/admission.env
    need '^admission/' 'admission/ folder'
  else
    echo 'This backup holds no account service (admission.env, admission/). That is right only for a home without one.'
  fi
else
  # Check pre-admission archives too; the restore path remains readable.
  need '^pds\.env$' pds.env
  need '^deploy\.env$' deploy.env
fi
need '^pds/' 'pds/ folder'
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
# The nightly snapshots of the apps beside this home (cherry-seed-app-backup.sh). A home without an app has no apps/;
# when it is there each app must be complete, or its data could not be brought back.
app_slugs="$(sed -n 's#^apps/\([^/][^/]*\)/.*#\1#p' "$listing" | sort -u)"
for slug in $app_slugs; do
  for file in snapshot.json SHA256SUMS database.dump vault.dump pgsodium_root.key storage.tar instance.env; do
    grep -qx "apps/$slug/$file" "$listing" || {
      echo "Backup holds the app $slug but its snapshot has no $file." >&2; exit 1; }
  done
done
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
# Each app snapshot: its own checksums, then a dump that really is a database dump. When the app's database is running
# on this server, its own pg_restore reads the dump back; elsewhere the header and checksum are what can be checked.
for slug in $app_slugs; do
  snapshot="$temporary/apps/$slug"
  (cd "$snapshot" && sha256sum --check --quiet SHA256SUMS) || { echo "The snapshot of the app $slug does not match its checksums." >&2; exit 1; }
  for dump in database.dump vault.dump; do
    [[ "$(head -c 5 "$snapshot/$dump")" == PGDMP ]] || { echo "The $dump of the app $slug is not a database dump." >&2; exit 1; }
  done
  tar -tf "$snapshot/storage.tar" >/dev/null || { echo "The file archive of the app $slug cannot be read." >&2; exit 1; }
  db="$(docker ps --quiet --filter "label=com.docker.compose.project=cherry-seed-$slug" --filter 'label=com.docker.compose.service=db' 2>/dev/null | head -n 1 || true)"
  if [[ -n "$db" ]]; then
    docker exec -i "$db" pg_restore --list <"$snapshot/database.dump" >/dev/null || { echo "The database dump of the app $slug cannot be read." >&2; exit 1; }
    echo "App $slug: snapshot complete; its database dump was read back by pg_restore."
  else
    echo "App $slug: snapshot complete; checksums and dump headers match (its database is not running here, so pg_restore did not read it)."
  fi
done
