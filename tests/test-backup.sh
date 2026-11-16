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
  if [[ "$created" == 'true' && -f /var/lib/open-dating-protocol/.synthetic-backup-test ]]; then
    rm -rf -- /etc/open-dating-protocol /opt/open-dating-protocol-pds /var/lib/open-dating-protocol /var/backups/open-dating-protocol
  fi
}
trap cleanup EXIT

install -d -m 0700 /var/lib/open-dating-protocol/pds
touch /var/lib/open-dating-protocol/.synthetic-backup-test
created='true'
install -d -m 0700 /etc/open-dating-protocol /opt/open-dating-protocol-pds /var/backups/open-dating-protocol
cp "$ROOT/deploy/self-host/compose.yaml" /opt/open-dating-protocol-pds/compose.yaml
printf 'PDS_HOSTNAME=pds.example.org\n' >/etc/open-dating-protocol/pds.env
printf 'PDS_LOCAL_PORT=31338\n' >/etc/open-dating-protocol/deploy.env
python3 - <<'PY'
import sqlite3
with sqlite3.connect('/var/lib/open-dating-protocol/pds/accounts.sqlite') as connection:
    connection.execute('CREATE TABLE synthetic (value TEXT)')
    connection.execute('INSERT INTO synthetic VALUES (?)', ('test',))
PY

bash "$ROOT/deploy/self-host/backup.sh"
archive="$(find /var/backups/open-dating-protocol -maxdepth 1 -type f -name 'odp-pds-*.tar.gz' -print -quit)"
[[ -n "$archive" ]] || { echo 'Backup archive was not created.' >&2; exit 1; }
bash "$ROOT/deploy/self-host/verify-backup.sh" "$archive"
echo 'Synthetic backup and restore test passed.'
