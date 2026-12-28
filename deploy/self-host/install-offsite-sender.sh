#!/usr/bin/env bash
set -Eeuo pipefail

usage() {
  echo 'Usage: sudo install-offsite-sender.sh [--name destination] --recipient age1... --host tailnet-host --host-key-file /path/to/verified-known-hosts' >&2
  echo '       sudo install-offsite-sender.sh [--name destination] --prepare-key' >&2
  echo 'Without --name this sets the main destination. With --name an extra destination is added beside it, with its own key, host key and age recipient.' >&2
}
if [[ "${1:-}" == '--help' ]]; then usage; exit 0; fi
[[ "${EUID:-$(id -u)}" -eq 0 ]] || { usage; exit 2; }
CONFIG=/etc/open-dating-protocol
PDS=/opt/open-dating-protocol-pds
name=''
if [[ "${1:-}" == '--name' ]]; then
  [[ $# -ge 3 && "$2" =~ ^[a-z][a-z0-9-]{1,40}$ ]] || { usage; exit 2; }
  name="$2"
  shift 2
fi
if [[ -n "$name" ]]; then
  key_file="$CONFIG/offsite-ssh-$name"
  known_file="$CONFIG/offsite-known-hosts-$name"
  env_file="$CONFIG/offsite-backup.d/$name.env"
else
  key_file="$CONFIG/offsite-ssh"
  known_file="$CONFIG/offsite-known-hosts"
  env_file="$CONFIG/offsite-backup.env"
fi
prepare_key() {
  [[ -d "$CONFIG" && -d "$PDS" ]] || { echo 'Install the PDS first.' >&2; exit 1; }
  if [[ ! -f "$key_file" ]]; then
    ssh-keygen -q -t ed25519 -N '' -f "$key_file" -C "odp-offsite-backup${name:+-$name}"
  fi
  chmod 0600 "$key_file"
}
if [[ $# -eq 1 && "$1" == '--prepare-key' ]]; then
  prepare_key
  echo "Sender public key: $key_file.pub"
  exit 0
fi
recipient='' host='' host_key_file=''
while (($#)); do
  case "$1" in
    # An option without its value would make `shift 2` fail, and `set -e` would end the script without a word.
    --recipient) [[ $# -ge 2 ]] || { usage; exit 2; }; recipient="$2"; shift 2 ;;
    --host) [[ $# -ge 2 ]] || { usage; exit 2; }; host="$2"; shift 2 ;;
    --host-key-file) [[ $# -ge 2 ]] || { usage; exit 2; }; host_key_file="$2"; shift 2 ;;
    *) usage; exit 2 ;;
  esac
done
[[ "$recipient" =~ ^age1[a-z0-9]{58}$ && "$host" =~ ^[a-zA-Z0-9.-]+$ && -f "$host_key_file" ]] || { usage; exit 2; }
# Homes installed before age joined the base packages lack it (found on the first real-domain install).
if ! command -v age >/dev/null; then
  { DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 -y -qq update >/dev/null &&
    DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 -y -qq install age >/dev/null; } ||
    { echo 'Could not install age.' >&2; exit 1; }
fi
for command in age ssh ssh-keygen systemctl; do command -v "$command" >/dev/null || exit 1; done
[[ "$(wc -l <"$host_key_file")" -eq 1 ]] || { echo 'Use one verified SSH host key.' >&2; exit 2; }
grep -Eq "^${host//./\.} ssh-ed25519 [A-Za-z0-9+/=]+$" "$host_key_file" || { echo 'Host key entry does not match target.' >&2; exit 2; }
SOURCE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
prepare_key
# Extra destinations live in a root-only directory: the sender sources these files as root.
if [[ -n "$name" ]]; then install -d -m 0700 -o root -g root "$CONFIG/offsite-backup.d"; fi
install -m 0644 "$host_key_file" "$known_file"
install -m 0755 "$SOURCE/offsite-send.sh" "$PDS/offsite-send.sh"
install -m 0755 "$SOURCE/health.sh" "$PDS/health.sh"
install -m 0755 "$SOURCE/odp-alert.py" "$PDS/odp-alert.py"
{
  printf 'ODP_OFFSITE_RECIPIENT=%q\n' "$recipient"
  printf 'ODP_OFFSITE_HOST=%q\n' "$host"
  printf 'ODP_OFFSITE_USER=odp-offsite\n'
  printf 'ODP_OFFSITE_SSH_KEY=%q\n' "$key_file"
  printf 'ODP_OFFSITE_KNOWN_HOSTS=%q\n' "$known_file"
} | install -m 0600 /dev/stdin "$env_file"
install -m 0644 "$SOURCE/systemd/odp-alert@.service" /etc/systemd/system/
install -m 0644 "$SOURCE/systemd/odp-pds-offsite.service" /etc/systemd/system/
install -m 0644 "$SOURCE/systemd/odp-pds-offsite.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now odp-pds-offsite.timer >/dev/null
echo 'Offsite sender installed. Give its public key to install-offsite-receiver.sh on the backup host:'
echo "$key_file.pub"
