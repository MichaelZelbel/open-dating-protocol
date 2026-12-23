#!/usr/bin/env bash
set -Eeuo pipefail

# One daily encrypted copy per destination. The main destination is offsite-backup.env;
# every further destination is its own mode-600 file in offsite-backup.d/NAME.env with the
# same variables. Each destination has its own age recipient, SSH key, pinned host key and
# private delivery state, and a failing destination never stops the others.
CONFIG=/etc/open-dating-protocol/offsite-backup.env
EXTRA=/etc/open-dating-protocol/offsite-backup.d
BACKUPS=/var/backups/open-dating-protocol
STATE=/var/lib/open-dating-protocol
for command in age ssh sha256sum flock sync; do command -v "$command" >/dev/null || exit 1; done

destinations=()
invalid=0
if [[ -f "$CONFIG" ]]; then destinations+=("$CONFIG|"); fi
if [[ -d "$EXTRA" && ! -L "$EXTRA" ]]; then
  for file in "$EXTRA"/*.env; do
    [[ -e "$file" ]] || continue
    name="$(basename "$file" .env)"
    # A bad file must not stop the other destinations: it is reported as a failed destination below.
    if [[ "$name" =~ ^[a-z][a-z0-9-]{1,40}$ && -f "$file" && ! -L "$file" ]]; then
      destinations+=("$file|.$name")
    else
      echo "Invalid destination file: $file" >&2
      invalid=1
    fi
  done
fi
[[ ${#destinations[@]} -gt 0 ]] || { echo 'Missing mode-600 offsite backup configuration.' >&2; exit 1; }

exec 9>/run/odp-offsite-backup.lock
flock -n 9 || exit 0
umask 077

send_one() {
CONFIG="$1" suffix="$2"
# The file is sourced, so only the user running the sender (root in production) may own it.
[[ -f "$CONFIG" && "$(stat -c %a "$CONFIG")" == 600 && "$(stat -c %u "$CONFIG")" == "$(id -u)" ]] || {
  echo "Missing mode-600 offsite backup configuration owned by the sender's user: $CONFIG" >&2; exit 1;
}
# Root-owned configuration contains only the public age recipient and SSH route.
source "$CONFIG"
: "${ODP_OFFSITE_RECIPIENT:?}" "${ODP_OFFSITE_HOST:?}" "${ODP_OFFSITE_USER:?}"
: "${ODP_OFFSITE_SSH_KEY:?}" "${ODP_OFFSITE_KNOWN_HOSTS:?}"
[[ "$ODP_OFFSITE_RECIPIENT" == age1* ]] || { echo 'Invalid age recipient.' >&2; exit 1; }
[[ "$ODP_OFFSITE_HOST" =~ ^[a-zA-Z0-9.-]+$ && "$ODP_OFFSITE_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || exit 1
[[ -f "$ODP_OFFSITE_SSH_KEY" && -f "$ODP_OFFSITE_KNOWN_HOSTS" ]] || exit 1

pending="$STATE/offsite-pending$suffix"
superseded="$STATE/offsite-superseded$suffix"
completed="$STATE/offsite-last-delivery$suffix"
checksum() { sha256sum -- "$1" | cut -d' ' -f1; }
route="$(printf '%s\n' "$ODP_OFFSITE_RECIPIENT" "$ODP_OFFSITE_USER" "$ODP_OFFSITE_HOST" "$(checksum "$ODP_OFFSITE_KNOWN_HOSTS")" | sha256sum | cut -d' ' -f1)"
staging=''
retired=''
receipt=''
delivery=''
cleanup_spool() {
  if [[ -n "$1" ]]; then
    rm -f -- "$1/archive.age" "$1/delivery"
    rmdir -- "$1"
  fi
}
# Deletes the encrypted copy kept aside for an old destination, if there is one.
drop_superseded() {
  if [[ -d "$superseded" && ! -L "$superseded" ]]; then
    local gone
    gone="$(mktemp -d "$STATE/.offsite-dropped.XXXXXX")"
    mv -T -- "$superseded" "$gone"
    sync -f "$STATE"
    cleanup_spool "$gone"
  fi
}
cleanup() {
  cleanup_spool "$staging"
  cleanup_spool "$retired"
  if [[ -n "$receipt" ]]; then rm -f -- "$receipt"; fi
  if [[ -n "$delivery" ]]; then rm -f -- "$delivery"; fi
}
trap cleanup EXIT

# A waiting copy is encrypted for the destination it was made for. When the recipient, host, user or host
# key was changed on purpose, that copy can never go to the new destination, and keeping it in place would
# block every later copy. It is moved aside (one place per destination, a name the pending logic never reads),
# a fresh copy is made below, and the old one is deleted only after the new destination accepted a fresh copy:
# local archives expire, and the new transfer may fail. It is never sent anywhere.
# Only a well-formed record of another route is moved; anything damaged is still refused further down.
if [[ -d "$pending" && ! -L "$pending" && -f "$pending/delivery" ]]; then
  old_route='' old_name='' old_source='' old_digest='' old_extra=''
  read -r old_route old_name old_source old_digest old_extra <"$pending/delivery" || true
  if [[ "$old_route" =~ ^[0-9a-f]{64}$ && "$old_route" != "$route" && -z "$old_extra" &&
        "$old_name" =~ ^odp-pds-[0-9]{8}T[0-9]{6}Z\.tar\.gz\.age$ &&
        "$old_source" =~ ^[0-9a-f]{64}$ && "$old_digest" =~ ^[0-9a-f]{64}$ ]]; then
    echo "The destination changed: setting aside the waiting encrypted copy $old_name made for the old one (it is never sent); a new copy is made for ${ODP_OFFSITE_HOST}."
    drop_superseded
    mv -T -- "$pending" "$superseded"
    sync -f "$STATE"
  fi
fi

if [[ ! -e "$pending" && ! -L "$pending" ]]; then
  archive="$(find "$BACKUPS" -maxdepth 1 -type f -name 'odp-pds-*.tar.gz' -printf '%T@ %p\n' | sort -nr | head -n 1 | cut -d' ' -f2-)"
  [[ -n "$archive" && -f "$archive.sha256" ]] || { echo 'No complete local backup.' >&2; exit 1; }
  name="$(basename "$archive").age"
  [[ "$name" =~ ^odp-pds-[0-9]{8}T[0-9]{6}Z\.tar\.gz\.age$ ]] || { echo 'Invalid local backup name.' >&2; exit 1; }
  read -r source_digest _ <"$archive.sha256"
  [[ "$source_digest" =~ ^[0-9a-f]{64}$ && "$(checksum "$archive")" == "$source_digest" ]] || {
    echo 'Local backup checksum failed.' >&2; exit 1;
  }
  if [[ -f "$completed" ]]; then
    read -r last_route last_name last_source _ <"$completed"
    if [[ "$last_route" == "$route" && "$last_name" == "$name" ]]; then
      [[ "$last_source" == "$source_digest" ]] || { echo 'Backup name already sent with different content.' >&2; exit 1; }
      drop_superseded
      echo "Encrypted off-host backup already accepted: $name (${ODP_OFFSITE_HOST})"
      exit 0
    fi
  fi
  [[ $(( $(date +%s) - $(stat -c %Y "$archive") )) -le 7200 ]] || { echo 'Latest local backup is stale.' >&2; exit 1; }

  staging="$(mktemp -d "$STATE/.offsite-encrypt.XXXXXX")"
  age --recipient "$ODP_OFFSITE_RECIPIENT" --output "$staging/archive.age" "$archive"
  digest="$(checksum "$staging/archive.age")"
  printf '%s %s %s %s\n' "$route" "$name" "$source_digest" "$digest" >"$staging/delivery"
  sync -f "$staging"
  mv -T -- "$staging" "$pending"
  staging=''
  sync -f "$STATE"
fi

[[ -d "$pending" && ! -L "$pending" ]] || { echo 'Invalid pending backup directory.' >&2; exit 1; }
read -r pending_route name source_digest digest extra <"$pending/delivery"
[[ "$pending_route" == "$route" ]] || { echo 'Pending backup record is damaged or belongs to a different peer or recipient; it was not sent.' >&2; exit 1; }
[[ -z "$extra" && "$name" =~ ^odp-pds-[0-9]{8}T[0-9]{6}Z\.tar\.gz\.age$ &&
   "$source_digest" =~ ^[0-9a-f]{64}$ && "$digest" =~ ^[0-9a-f]{64}$ && "$(checksum "$pending/archive.age")" == "$digest" ]] || {
  echo 'Pending encrypted backup checksum or delivery record failed.' >&2; exit 1;
}
ssh -i "$ODP_OFFSITE_SSH_KEY" -o BatchMode=yes -o IdentitiesOnly=yes \
  -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$ODP_OFFSITE_KNOWN_HOSTS" \
  "${ODP_OFFSITE_USER}@${ODP_OFFSITE_HOST}" "receive $name $digest" <"$pending/archive.age"
receipt="$(mktemp "$STATE/.offsite-last-receipt.XXXXXX")"
printf '%s  %s\n' "$digest" "$name" >"$receipt"
mv -T -- "$receipt" "$STATE/offsite-last-receipt$suffix"
receipt=''
delivery="$(mktemp "$STATE/.offsite-last-delivery.XXXXXX")"
cat "$pending/delivery" >"$delivery"
mv -T -- "$delivery" "$completed"
delivery=''
date -u +%s >"$STATE/offsite-last-success$suffix"
chmod 0600 "$STATE/offsite-last-success$suffix"
sync -f "$STATE"
retired="$(mktemp -d "$STATE/.offsite-complete.XXXXXX")"
mv -T -- "$pending" "$retired"
sync -f "$STATE"
# A fresh copy was accepted by the current destination: the copy kept aside for an old one is no longer needed.
drop_superseded
echo "Encrypted off-host backup accepted: $name (${ODP_OFFSITE_HOST})"
}

failed=$invalid
for entry in "${destinations[@]}"; do
  # A subshell keeps each destination's variables, trap and exit status to itself. It must not
  # be the condition of an if or the left side of ||, because bash switches `set -e` off inside those.
  set +e
  ( set -e; send_one "${entry%%|*}" "${entry#*|}" )
  status=$?
  set -e
  if [[ $status -ne 0 ]]; then
    echo "Off-host backup to ${entry%%|*} failed." >&2
    [[ $failed -ne 0 ]] || failed=$status
  fi
done
exit "$failed"
