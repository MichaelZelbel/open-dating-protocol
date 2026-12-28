#!/usr/bin/env bash
# Put a Cherry Seed app's snapshot (see cherry-seed-app-backup.sh) back on a server that has no data of that app yet.
#
#   sudo bash deploy/self-host/restore-cherry-seed.sh SLUG /path/to/apps/SLUG
#
# /path/to/apps/SLUG is the folder `apps/SLUG` of an extracted home backup (or of a verified off-host copy).
# It restores the app's secrets and saved answers, creates the app's Docker volumes, and puts the database, its
# secret store and the uploaded files back. It does not start the app: run install-cherry-seed.sh with the same
# answers afterwards (it reuses the restored secrets and starts the app on the restored data).
# It refuses to run when the app already has data on this server, and never deletes anything.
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
umask 077

for file in snapshot.json SHA256SUMS database.dump vault.dump pgsodium_root.key storage.tar instance.env; do
  [[ -s "$snapshot/$file" ]] || die "The snapshot has no $file; it is not complete."
done
(cd "$snapshot" && sha256sum --check --quiet SHA256SUMS) || die 'The snapshot does not match its checksums; use another copy.'
grep -q "^CS_SLUG='$slug'$" "$snapshot/instance.env" || die "This snapshot is not of the app $slug."
command -v docker >/dev/null || die 'Docker is not installed: run install-prerequisites.sh first.'
tar --version 2>/dev/null | head -n 1 | grep -q GNU || die 'GNU tar is needed to keep the file attributes.'

if [[ -e "$state/instance.env" ]] || [[ -n "$(docker volume ls --quiet --filter "label=com.docker.compose.project=$project")" ]]; then
  die "The app $slug already has data on this server ($state or the Docker volumes of $project). Nothing was changed. Restore onto a server without it, or remove it first (deploy/cherry-seed/down.sh)."
fi

[[ "${EUID:-$(id -u)}" -eq 0 ]] || die 'Run this with sudo.' 2
echo "==> Restore the app's secrets and saved answers."
install -d -m 0700 "$STATE_ROOT" "$state" "$ANSWERS_DIR"
install -m 0600 "$snapshot/instance.env" "$state/instance.env"
if [[ -d "$snapshot/etc" ]]; then
  for file in "$snapshot/etc"/*; do
    [[ -f "$file" ]] && install -m 0600 -o root -g root "$file" "$ANSWERS_DIR/"
  done
fi

compose=(docker compose --progress quiet --project-name "$project" --file "$cherry/compose.yaml" --file "$cherry/compose.production.yaml" --env-file "$state/instance.env")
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
volume="$(docker volume ls --quiet --filter "label=com.docker.compose.project=$project" --filter 'label=com.docker.compose.volume=storage-data' | head -n 1)"
[[ -n "$volume" ]] || die 'The file volume was not created.'
tar --xattrs --xattrs-include='user.*' --numeric-owner -C "$(docker volume inspect --format '{{.Mountpoint}}' "$volume")" -xf "$snapshot/storage.tar"
"${compose[@]}" stop db >/dev/null

echo
echo "The data of the app $slug is back. Now run install-cherry-seed.sh with the same answers as before:"
echo "it reuses the restored secrets ($state/instance.env) and the saved answers in $ANSWERS_DIR, and starts the app."
