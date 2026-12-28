#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
[[ "${EUID:-$(id -u)}" -eq 0 ]] || { echo 'Run this synthetic backup test with sudo.' >&2; exit 1; }
for path in /etc/open-dating-protocol /opt/open-dating-protocol-pds /var/lib/open-dating-protocol /var/backups/open-dating-protocol; do
  [[ ! -e "$path" ]] || { echo "Refusing to test because $path exists." >&2; exit 1; }
done
if docker inspect odp-pds >/dev/null 2>&1; then
  echo 'Refusing to test while a durable PDS container exists.' >&2
  exit 1
fi

created='false'
cleanup() {
  # Keep the failing status: an EXIT trap otherwise reports its own last command.
  local result=$?
  if [[ "$created" == 'true' && -f /var/lib/open-dating-protocol/.synthetic-backup-test ]]; then
    rm -rf -- /etc/open-dating-protocol /opt/open-dating-protocol-pds /var/lib/open-dating-protocol /var/backups/open-dating-protocol
  fi
  exit "$result"
}
trap cleanup EXIT

install -d -m 0700 /var/lib/open-dating-protocol/pds /var/lib/open-dating-protocol/admission
touch /var/lib/open-dating-protocol/.synthetic-backup-test
created='true'
install -d -m 0700 /etc/open-dating-protocol /opt/open-dating-protocol-pds /var/backups/open-dating-protocol
cp "$ROOT/deploy/self-host/compose.yaml" /opt/open-dating-protocol-pds/compose.yaml
printf 'PDS_HOSTNAME=pds.example.org\n' >/etc/open-dating-protocol/pds.env
printf 'PDS_LOCAL_PORT=31338\nPDS_RUN_AS=4242:4242\n' >/etc/open-dating-protocol/deploy.env
printf 'ODP_SPACE_AUTHORITY_PASSWORD=synthetic\n' >/etc/open-dating-protocol/authority.env
printf 'ODP_ADMISSION_PORT=31339\n' >/etc/open-dating-protocol/admission.env
python3 - <<'PY'
import sqlite3
for path in ('/var/lib/open-dating-protocol/pds/accounts.sqlite',
             '/var/lib/open-dating-protocol/admission/membership.sqlite'):
    connection = sqlite3.connect(path)
    try:
        connection.execute('CREATE TABLE synthetic (value TEXT)')
        connection.execute('INSERT INTO synthetic VALUES (?)', ('test',))
        connection.commit()
    finally:
        connection.close()
PY

run_backup() {
  local reported
  reported="$(bash "$ROOT/deploy/self-host/backup.sh" | tail -n 1)"
  [[ "$reported" == 'Backup written: '* ]] || { echo "Backup reported no archive: $reported" >&2; exit 1; }
  archive="${reported#Backup written: }"
  [[ -f "$archive" ]] || { echo 'Backup archive was not created.' >&2; exit 1; }
}

# A home without the optional fictional examples: the older archive shape.
run_backup
bash "$ROOT/deploy/self-host/verify-backup.sh" "$archive"
# Finish reading the archive before grep -q can exit early and give tar SIGPIPE.
listing="$(tar -tzf "$archive")"
if grep -q '^examples/' <<<"$listing"; then
  echo 'Backup invented an examples directory that this home does not have.' >&2
  exit 1
fi

# The same home once the ten fictional did:web examples are loaded. Their
# passwords, signing keys and published documents exist nowhere else.
python3 - <<'PY'
import json
import os
from pathlib import Path

host = 'pds.example.org'
root = Path('/var/lib/open-dating-protocol/examples')
accounts = []
for index in range(1, 11):
    identifier = f'{index:02d}'
    handle = f'demo-{identifier}.{host}'
    accounts.append({'id': identifier, 'did': f'did:web:{handle}', 'handle': handle,
                     'email': f'demo-{identifier}@examples.{host}',
                     'password': f'synthetic-password-{identifier}',
                     'initialPublicKey': f'did:key:zSynthetic{identifier}',
                     'initialPrivateKeyHex': 'ab' * 32})
    document = root / 'did' / handle
    document.mkdir(parents=True, exist_ok=True)
    (document / 'did.json').write_text(json.dumps({'id': f'did:web:{handle}'}) + '\n')
state = {'version': 1, 'host': host, 'spaceUri': f'at:space/did:web:authority.{host}/com.opendatingprotocol.datingSpace/main',
         'fixtureDigest': 'cd' * 32, 'accounts': accounts}
(root / 'state.json').write_text(json.dumps(state) + '\n')
os.chmod(root / 'state.json', 0o600)
PY

run_backup
listing="$(tar -tzf "$archive")"
grep -Fqx 'examples/state.json' <<<"$listing" || {
  echo 'Backup left out the example credential state.' >&2; exit 1; }
for index in 01 02 03 04 05 06 07 08 09 10; do
  grep -Fqx "examples/did/demo-$index.pds.example.org/did.json" <<<"$listing" || {
    echo "Backup left out the did:web document of demo-$index." >&2; exit 1; }
done
bash "$ROOT/deploy/self-host/verify-backup.sh" "$archive"

# A home that is another home's standby: its keys and copies are in the archive.
install -d -m 0700 /var/lib/open-dating-protocol/standby/copies
printf 'synthetic-key' >/var/lib/open-dating-protocol/standby/attestation-key.json
printf 'synthetic-copy' >/var/lib/open-dating-protocol/standby/copies/member.json
python3 -c "import sqlite3; c=sqlite3.connect('/var/lib/open-dating-protocol/standby/standby.sqlite'); c.execute('CREATE TABLE t (v TEXT)'); c.commit(); c.close()"
run_backup
listing="$(tar -tzf "$archive")"
for entry in standby/attestation-key.json standby/copies/member.json standby/standby.sqlite; do
  grep -Fqx "$entry" <<<"$listing" || { echo "Backup left out $entry." >&2; exit 1; }
done
bash "$ROOT/deploy/self-host/verify-backup.sh" "$archive"
# Standby copies without the attestation key are not a recoverable standby.
rm -f -- /var/lib/open-dating-protocol/standby/attestation-key.json
run_backup
if bash "$ROOT/deploy/self-host/verify-backup.sh" "$archive" >/dev/null 2>&1; then
  echo 'Verification accepted a standby backup without its attestation key.' >&2; exit 1
fi
rm -rf -- /var/lib/open-dating-protocol/standby
run_backup
listing="$(tar -tzf "$archive")"
if grep -q '^standby/' <<<"$listing"; then
  echo 'Backup invented a standby directory that this home does not have.' >&2; exit 1
fi

# An incomplete examples directory must not pass as a recoverable backup.
rm -f -- /var/lib/open-dating-protocol/examples/did/demo-07.pds.example.org/did.json
run_backup
if bash "$ROOT/deploy/self-host/verify-backup.sh" "$archive" >/dev/null 2>&1; then
  echo 'Verification accepted a backup missing an example did:web document.' >&2
  exit 1
fi

echo 'Synthetic backup and restore test passed, with and without fictional examples.'
