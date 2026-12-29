#!/usr/bin/env bash
# Snapshot of one Cherry Seed app, taken shortly before the home's nightly backup (03:15 UTC) so that the backup,
# and with it the encrypted off-host copy, holds the app's data too.
#
#   cherry-seed-app-backup.sh SLUG           write /var/lib/open-dating-protocol/apps/SLUG (root only)
#   cherry-seed-app-backup.sh --check SLUG   fail when that snapshot is missing or older than 30 hours
#
# The snapshot is built beside the old one and swapped in only when it is complete, so a failed run leaves
# yesterday's snapshot where it was. It holds:
#   database.dump       the app's database (accounts, matches, chats, file records), pg_dump custom format
#   vault.dump          the database's secret store (the chat copy key), which only opens with pgsodium_root.key
#   pgsodium_root.key   the key of that secret store (it lives in a Docker volume, not in the database)
#   roles.sql           the database roles, without passwords (a record; the restore does not need it)
#   storage.tar         the uploaded files, with the extended attributes the file store keeps content types in
#   instance.env        the app's secrets. CS_MANAGED_KEY in it decrypts the members' home passwords and
#                       recovery keys: a database without it is not enough
#   etc/                the saved answers (/etc/cherry-seed/SLUG.*)
#   snapshot.json, SHA256SUMS
# Restore: restore-cherry-seed.sh (see the Cherry Seed section of README.md).
set -Eeuo pipefail

STATE_ROOT="${CHERRY_SEED_STATE_ROOT:-/var/lib/cherry-seed}"
ANSWERS_DIR="${CHERRY_SEED_ANSWERS_DIR:-/etc/cherry-seed}"
APPS="${ODP_APPS_BACKUP_DIR:-/var/lib/open-dating-protocol/apps}"
LOCK_DIR="${CHERRY_SEED_BACKUP_LOCK_DIR:-/run}"
MAX_AGE_HOURS="${CHERRY_SEED_SNAPSHOT_MAX_AGE_HOURS:-30}"
# Schemas that Supabase's images own and recreate themselves; every other schema is the app's and is kept.
MANAGED_SCHEMAS="information_schema extensions graphql graphql_public net pgbouncer realtime _realtime supabase_functions vault cron pgsodium pgsodium_masks pgtle"

die() { printf '%s\n' "$1" >&2; exit "${2:-1}"; }
check_only=false
if [[ "${1:-}" == --check ]]; then check_only=true; shift; fi
[[ "$#" -eq 1 && "$1" =~ ^[a-z][a-z0-9-]{0,29}$ ]] || die 'Usage: cherry-seed-app-backup.sh [--check] SLUG' 2
slug="$1"
dest="$APPS/$slug"

if $check_only; then
  [[ -f "$dest/snapshot.json" ]] || die "There is no snapshot of the app $slug in $dest. The nightly snapshot has not run or has never succeeded: journalctl -u cherry-seed-backup@$slug.service"
  created="$(sed -n 's/.*"createdEpoch": *\([0-9][0-9]*\).*/\1/p' "$dest/snapshot.json")"
  [[ "$created" =~ ^[0-9]+$ ]] || die "The snapshot of the app $slug has no readable date."
  age=$(( $(date +%s) - created ))
  (( age <= MAX_AGE_HOURS * 3600 )) || die "The last good snapshot of the app $slug is $(( age / 3600 )) hours old (more than $MAX_AGE_HOURS). The nightly snapshot keeps failing: journalctl -u cherry-seed-backup@$slug.service"
  exit 0
fi

umask 077
state="$STATE_ROOT/$slug"
[[ -f "$state/instance.env" ]] || die "$state/instance.env does not exist: there is no app $slug on this server."
install -d -m 0700 "$APPS"
exec 9>"$LOCK_DIR/cherry-seed-backup-$slug.lock"
flock -n 9 || die "A snapshot of the app $slug is already running."

# Built beside the apps directory, on the same file system but outside what the nightly backup archives.
parent="$(dirname -- "$APPS")"
old="$parent/.apps-$slug.old"
# A run that was killed between its two renames left yesterday's snapshot under the old name: put it back.
[[ -d "$dest" || ! -d "$old" ]] || mv -T "$old" "$dest"
# A run that was killed also left its half-made copy. This run holds the lock, so nobody uses it.
rm -rf -- "$parent/.apps-$slug.new."*
work="$(mktemp -d "$parent/.apps-$slug.new.XXXXXX")"
project="cherry-seed-$slug"
paused=''
cleanup() {
  [[ -z "$paused" ]] || docker unpause "$paused" >/dev/null 2>&1 || true
  # Stopped between the two renames below: yesterday's snapshot goes back, or tonight's backup would have none.
  [[ -d "$dest" || ! -d "$old" ]] || mv -T -- "$old" "$dest" || true
  rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

container() { docker ps --quiet --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$1" | head -n 1; }
db="$(container db)"
[[ -n "$db" ]] || die "The database of the app $slug is not running, so there is nothing to snapshot. Start it: systemctl start cherry-seed-$slug.service"
storage="$(container storage)"
[[ -n "$storage" ]] || die "The file store of the app $slug is not running."
# A run that was killed while the file store was frozen left it so: members could open no picture since.
if [[ "$(docker inspect --format '{{.State.Paused}}' "$storage" 2>/dev/null || true)" == true ]]; then docker unpause "$storage" >/dev/null; fi
volume="$(docker volume ls --quiet --filter "label=com.docker.compose.project=$project" --filter 'label=com.docker.compose.volume=storage-data' | head -n 1)"
[[ -n "$volume" ]] || die "The file volume of the app $slug was not found."
mount="$(docker volume inspect --format '{{.Mountpoint}}' "$volume")"
[[ -d "$mount" ]] || die "The file volume of the app $slug is not readable at $mount."
tar --version 2>/dev/null | head -n 1 | grep -q GNU || die 'GNU tar is needed to keep the file attributes.'

psql_db() { docker exec -i "$db" psql -U supabase_admin -d postgres --no-psqlrc -At "$@"; }
schemas=()
while IFS= read -r schema; do
  case " $MANAGED_SCHEMAS " in *" $schema "*) continue ;; esac
  schemas+=(-n "$schema")
done < <(psql_db -c "select nspname from pg_namespace where nspname not like 'pg\\_%' order by 1")
((${#schemas[@]})) || die "The database of the app $slug has no schema to snapshot."

# The file store writes the file and its database record in two steps: freeze it while both are copied.
docker pause "$storage" >/dev/null
paused="$storage"
tar --xattrs --xattrs-include='user.*' --numeric-owner -C "$mount" -cf "$work/storage.tar" .
docker exec "$db" pg_dump -U supabase_admin -d postgres --format=custom "${schemas[@]}" >"$work/database.dump"
docker exec "$db" pg_dump -U supabase_admin -d postgres --format=custom --data-only --table vault.secrets >"$work/vault.dump"
docker unpause "$paused" >/dev/null
paused=''
docker exec "$db" pg_dumpall -U supabase_admin --roles-only --no-role-passwords >"$work/roles.sql"
docker exec "$db" cat /etc/postgresql-custom/pgsodium_root.key >"$work/pgsodium_root.key"
install -m 0600 "$state/instance.env" "$work/instance.env"
install -d -m 0700 "$work/etc"
for file in "$ANSWERS_DIR/$slug".*; do
  [[ -f "$file" ]] && install -m 0600 "$file" "$work/etc/"
done

# Whatever was written must be readable before it may replace yesterday's snapshot.
for file in database.dump vault.dump pgsodium_root.key storage.tar instance.env; do
  [[ -s "$work/$file" ]] || die "The snapshot has no $file."
done
docker exec -i "$db" pg_restore --list <"$work/database.dump" >/dev/null || die 'The database dump cannot be read back.'
docker exec -i "$db" pg_restore --list <"$work/vault.dump" >/dev/null || die 'The secret store dump cannot be read back.'
tar -tf "$work/storage.tar" >/dev/null || die 'The file archive cannot be read back.'
printf '{\n  "slug": "%s",\n  "createdAt": "%s",\n  "createdEpoch": %s\n}\n' "$slug" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(date +%s)" >"$work/snapshot.json"
(cd "$work" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum >SHA256SUMS)

rm -rf -- "$old"
[[ ! -d "$dest" ]] || mv -T "$dest" "$old"
mv -T "$work" "$dest"
rm -rf -- "$old"
printf 'Snapshot of the app %s written to %s\n' "$slug" "$dest"
