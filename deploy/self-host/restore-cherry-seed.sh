#!/usr/bin/env bash
# Put a Cherry Seed app's snapshot (see cherry-seed-app-backup.sh) back on a server that has no data of that app yet.
#
#   sudo bash deploy/self-host/restore-cherry-seed.sh SLUG /path/to/apps/SLUG
#
# /path/to/apps/SLUG is the folder `apps/SLUG` of an extracted home backup (or of a verified off-host copy).
# It restores the app's secrets and saved answers, creates the app's Docker volumes, and puts the database, its
# secret store and the uploaded files back. It does not start the app: run install-cherry-seed.sh with the same
# answers afterwards (it reuses the restored secrets and starts the app on the restored data).
# It refuses to run when the app already has data on this server. A restore that stops half-way removes what it has
# created itself, so the same command can be run again; it never deletes anything else.
set -Eeuo pipefail

source_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
cherry="$source_dir/deploy/cherry-seed"
STATE_ROOT="${CHERRY_SEED_STATE_ROOT:-/var/lib/cherry-seed}"
ANSWERS_DIR="${CHERRY_SEED_ANSWERS_DIR:-/etc/cherry-seed}"
die() { printf '%s\n' "$1" >&2; exit "${2:-1}"; }

[[ "$#" -eq 2 && "$1" =~ ^[a-z][a-z0-9-]{0,29}$ && -d "$2" ]] || die 'Usage: sudo bash restore-cherry-seed.sh SLUG /path/to/apps/SLUG' 2
slug="$1" snapshot="$(realpath -- "$2")"
project="cherry-seed-$slug"
state="$STATE_ROOT/$slug"
label="label=com.docker.compose.project=$project"
# The app's secrets carry this name until everything is back. An app that has run has instance.env instead, so what is
# found under this name is always an unfinished restore, and removing that never touches an app's own data.
pending="$state/instance.env.restoring"
umask 077

for file in snapshot.json SHA256SUMS database.dump vault.dump pgsodium_root.key storage.tar instance.env; do
  [[ -s "$snapshot/$file" ]] || die "The snapshot has no $file; it is not complete."
done
(cd "$snapshot" && sha256sum --check --quiet SHA256SUMS) || die 'The snapshot does not match its checksums; use another copy.'
grep -q "^CS_SLUG='$slug'$" "$snapshot/instance.env" || die "This snapshot is not of the app $slug."
command -v docker >/dev/null || die 'Docker is not installed: run install-prerequisites.sh first.'
tar --version 2>/dev/null | head -n 1 | grep -q GNU || die 'GNU tar is needed to keep the file attributes.'

if [[ -e "$state/instance.env" ]] || [[ ! -e "$pending" && -n "$(docker volume ls --quiet --filter "$label")" ]]; then
  die "The app $slug already has data on this server ($state or the Docker volumes of $project). Nothing was changed. Restore onto a server without it, or remove the app first: the Remove steps of the Cherry Seed section in deploy/self-host/README.md. They delete its data."
fi
[[ "${EUID:-$(id -u)}" -eq 0 ]] || die 'Run this with sudo.' 2

# Removes what an unfinished restore has created, and nothing else.
undo() {
  local ids
  ids="$(docker ps --all --quiet --filter "$label")" || return 1
  [[ -z "$ids" ]] || docker rm --force --volumes $ids >/dev/null || return 1
  ids="$(docker network ls --quiet --filter "$label")" || return 1
  [[ -z "$ids" ]] || docker network rm $ids >/dev/null || return 1
  ids="$(docker volume ls --quiet --filter "$label")" || return 1
  [[ -z "$ids" ]] || docker volume rm $ids >/dev/null || return 1
  rm -f -- "$pending"
  rmdir --ignore-fail-on-non-empty -- "$state"
}
if [[ -e "$pending" ]]; then
  echo '==> An earlier restore did not finish: remove what it created and start over.'
  undo || die 'That did not work; see the message above.'
fi
finished=false
on_exit() {
  local code=$?
  $finished && return
  echo 'The restore stopped before it was complete. What it created is removed, so that you can run it again.' >&2
  undo || echo 'Not everything could be removed; the next run of this command tries that again first.' >&2
  exit "$code"
}
install -d -m 0700 "$STATE_ROOT" "$state"
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "==> Restore the app's secrets."
install -m 0600 "$snapshot/instance.env" "$pending"
compose=(docker compose --progress quiet --project-name "$project" --file "$cherry/compose.yaml" --file "$cherry/compose.production.yaml" --env-file "$pending")
export CS_STATE_DIR="$state" CS_APP_IMAGE_TAG=restore
echo '==> Create the empty database and file store.'
"${compose[@]}" up --detach --wait --wait-timeout 300 db
"${compose[@]}" create storage
db="$("${compose[@]}" ps --quiet db)"

echo '==> Put the secret store key back, then the database.'
docker exec -i "$db" sh -c 'cat >/etc/postgresql-custom/pgsodium_root.key' <"$snapshot/pgsodium_root.key"
docker restart "$db" >/dev/null
for _ in $(seq 60); do docker exec "$db" pg_isready -U postgres -h localhost >/dev/null 2>&1 && break; sleep 2; done
docker exec -i "$db" pg_restore -U supabase_admin -d postgres --clean --if-exists --exit-on-error --single-transaction <"$snapshot/database.dump"
docker exec -i "$db" pg_restore -U supabase_admin -d postgres --data-only --exit-on-error --single-transaction <"$snapshot/vault.dump"

echo '==> Put the uploaded files back.'
volume="$(docker volume ls --quiet --filter "$label" --filter 'label=com.docker.compose.volume=storage-data' | head -n 1)"
[[ -n "$volume" ]] || die 'The file volume was not created.'
tar --xattrs --xattrs-include='user.*' --numeric-owner -C "$(docker volume inspect --format '{{.Mountpoint}}' "$volume")" -xf "$snapshot/storage.tar"
"${compose[@]}" stop db >/dev/null

echo '==> Restore the saved answers.'
install -d -m 0700 "$ANSWERS_DIR"
for file in "$snapshot/etc"/*; do
  target="$ANSWERS_DIR/$(basename -- "$file")"
  if [[ ! -f "$file" ]] || cmp -s -- "$file" "$target"; then continue; fi
  install -m 0600 -o root -g root --backup=simple --suffix=.before-restore "$file" "$target"  # one that differs is kept
done
finished=true  # before the rename: once it is done the data belongs to the app, and nothing here may remove it
mv -- "$pending" "$state/instance.env"

echo
echo "The data of the app $slug is back. Now run install-cherry-seed.sh with the same answers as before:"
echo "it reuses the restored secrets ($state/instance.env) and the saved answers in $ANSWERS_DIR, and starts the app."
