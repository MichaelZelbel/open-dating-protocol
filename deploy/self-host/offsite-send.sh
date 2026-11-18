#!/usr/bin/env bash
set -Eeuo pipefail

CONFIG=/etc/open-dating-protocol/offsite-backup.env
BACKUPS=/var/backups/open-dating-protocol
[[ -f "$CONFIG" && "$(stat -c %a "$CONFIG")" == 600 ]] || { echo 'Missing mode-600 offsite backup configuration.' >&2; exit 1; }
# Root-owned configuration contains only the public age recipient and SSH route.
source "$CONFIG"
: "${ODP_OFFSITE_RECIPIENT:?}" "${ODP_OFFSITE_HOST:?}" "${ODP_OFFSITE_USER:?}"
: "${ODP_OFFSITE_SSH_KEY:?}" "${ODP_OFFSITE_KNOWN_HOSTS:?}"
[[ "$ODP_OFFSITE_RECIPIENT" == age1* ]] || { echo 'Invalid age recipient.' >&2; exit 1; }
[[ "$ODP_OFFSITE_HOST" =~ ^[a-zA-Z0-9.-]+$ && "$ODP_OFFSITE_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || exit 1
[[ -f "$ODP_OFFSITE_SSH_KEY" && -f "$ODP_OFFSITE_KNOWN_HOSTS" ]] || exit 1
for command in age ssh sha256sum flock; do command -v "$command" >/dev/null || exit 1; done

exec 9>/run/odp-offsite-backup.lock
flock -n 9 || exit 0
archive="$(find "$BACKUPS" -maxdepth 1 -type f -name 'odp-pds-*.tar.gz' -printf '%T@ %p\n' | sort -nr | head -n 1 | cut -d' ' -f2-)"
[[ -n "$archive" && -f "$archive.sha256" ]] || { echo 'No complete local backup.' >&2; exit 1; }
[[ $(( $(date +%s) - $(stat -c %Y "$archive") )) -le 7200 ]] || { echo 'Latest local backup is stale.' >&2; exit 1; }
(cd "$BACKUPS" && sha256sum --check --status "$(basename "$archive").sha256") || { echo 'Local backup checksum failed.' >&2; exit 1; }

encrypted="$(mktemp "$BACKUPS/.odp-offsite.XXXXXX")"
receipt=''
trap 'rm -f -- "$encrypted"; if [[ -n "$receipt" ]]; then rm -f -- "$receipt"; fi' EXIT
age --recipient "$ODP_OFFSITE_RECIPIENT" --output "$encrypted" "$archive"
chmod 0600 "$encrypted"
name="$(basename "$archive").age"
digest="$(sha256sum "$encrypted" | cut -d' ' -f1)"
ssh -i "$ODP_OFFSITE_SSH_KEY" -o BatchMode=yes -o IdentitiesOnly=yes \
  -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$ODP_OFFSITE_KNOWN_HOSTS" \
  "${ODP_OFFSITE_USER}@${ODP_OFFSITE_HOST}" "receive $name $digest" <"$encrypted"
receipt="$(mktemp /var/lib/open-dating-protocol/.offsite-last-receipt.XXXXXX)"
printf '%s  %s\n' "$digest" "$name" >"$receipt"
chmod 0600 "$receipt"
mv -- "$receipt" /var/lib/open-dating-protocol/offsite-last-receipt
receipt=''
date -u +%s > /var/lib/open-dating-protocol/offsite-last-success
chmod 0600 /var/lib/open-dating-protocol/offsite-last-success
echo "Encrypted off-host backup accepted: $name"
