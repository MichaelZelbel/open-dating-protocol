#!/usr/bin/env bash
set -Eeuo pipefail

[[ "${EUID:-$(id -u)}" -eq 0 && $# -eq 1 && -f "$1" ]] || {
  echo 'Usage: sudo install-offsite-receiver.sh /path/to/ax41-offsite-ssh.pub' >&2; exit 2;
}
SOURCE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
public_key="$(cat "$1")"
[[ "$public_key" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ .*)?$ ]] || { echo 'Expected an Ed25519 SSH public key.' >&2; exit 2; }
id odp-offsite >/dev/null 2>&1 || useradd --system --home-dir /var/lib/odp-offsite --shell /bin/sh --no-create-home odp-offsite
passwd -l odp-offsite >/dev/null
install -d -m 0700 -o odp-offsite -g odp-offsite /var/lib/odp-offsite /var/lib/odp-offsite/.ssh /srv/odp-offsite-backups
install -m 0755 -o root -g root "$SOURCE/offsite-receive.py" /usr/local/lib/odp-offsite-receive
install -m 0644 "$SOURCE/systemd/odp-offsite-prune.service" /etc/systemd/system/
install -m 0644 "$SOURCE/systemd/odp-offsite-prune.timer" /etc/systemd/system/
printf 'restrict,command="/usr/local/lib/odp-offsite-receive" %s\n' "$public_key" \
  | install -m 0600 -o odp-offsite -g odp-offsite /dev/stdin /var/lib/odp-offsite/.ssh/authorized_keys
systemctl daemon-reload
systemctl enable --now odp-offsite-prune.timer >/dev/null
echo 'Restricted append-only encrypted backup receiver installed. No network service changed.'
