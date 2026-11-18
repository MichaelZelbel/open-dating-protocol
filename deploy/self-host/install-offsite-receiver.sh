#!/usr/bin/env bash
set -Eeuo pipefail

usage() { echo 'Usage: sudo install-offsite-receiver.sh [--peer home-id] /path/to/offsite-ssh.pub'; }
if [[ "${1:-}" == '--help' ]]; then usage; exit 0; fi
peer=''
if [[ "${1:-}" == '--peer' ]]; then
  [[ $# -eq 3 && "$2" =~ ^[a-z][a-z0-9-]{1,40}$ ]] || { usage >&2; exit 2; }
  peer="$2"
  shift 2
fi
[[ "${EUID:-$(id -u)}" -eq 0 && $# -eq 1 && -f "$1" ]] || { usage >&2; exit 2; }
SOURCE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
public_key="$(cat "$1")"
[[ "$public_key" != *$'\n'* && "$public_key" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ .*)?$ ]] || {
  echo 'Expected one Ed25519 SSH public key.' >&2; exit 2;
}
read -r key_type key_body _ <<<"$public_key"
ssh-keygen -l -f "$1" >/dev/null
exec 9>/run/odp-offsite-receiver-install.lock
flock -x 9
id odp-offsite >/dev/null 2>&1 || useradd --system --home-dir /var/lib/odp-offsite --shell /bin/sh --no-create-home odp-offsite
passwd -l odp-offsite >/dev/null
storage=/srv/odp-offsite-backups
keys=/var/lib/odp-offsite/.ssh/authorized_keys
receiver=/usr/local/lib/odp-offsite-receive
install -d -m 0700 -o odp-offsite -g odp-offsite /var/lib/odp-offsite /var/lib/odp-offsite/.ssh "$storage"
command="$receiver"
if [[ -n "$peer" ]]; then
  [[ ! -L "$storage/peers" && ! -L "$storage/peers/$peer" ]] || { echo 'Unsafe backup peer path.' >&2; exit 1; }
  install -d -m 0700 -o odp-offsite -g odp-offsite "$storage/peers" "$storage/peers/$peer"
  command+=" --peer $peer"
fi
[[ ! -L "$keys" ]] || { echo 'Unsafe authorized_keys path.' >&2; exit 1; }
if [[ ! -f "$keys" ]]; then
  install -m 0600 -o odp-offsite -g odp-offsite /dev/null "$keys"
fi
entry="restrict,command=\"$command\" $key_type $key_body"
if ! grep -Fq -- "$entry" "$keys"; then
  if grep -Fq -- " $key_type $key_body" "$keys"; then
    echo 'This SSH key already belongs to a different backup destination. Use a separate sender key.' >&2; exit 1
  fi
  printf '\n%s\n' "$entry" >>"$keys"
fi
install -m 0755 -o root -g root "$SOURCE/offsite-receive.py" /usr/local/lib/odp-offsite-receive
install -m 0644 "$SOURCE/systemd/odp-offsite-prune.service" /etc/systemd/system/
install -m 0644 "$SOURCE/systemd/odp-offsite-prune.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now odp-offsite-prune.timer >/dev/null
echo 'Restricted append-only encrypted backup receiver installed. No network service changed.'
