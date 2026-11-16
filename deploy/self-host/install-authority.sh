#!/usr/bin/env bash
set -Eeuo pipefail

# Add one ODP dating Space authority to a PDS installed by install.sh.
# No partner admission service or public reverse proxy is installed here.
SOURCE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
CONFIG=/etc/open-dating-protocol
PDS=/opt/open-dating-protocol-pds
[[ "${EUID:-$(id -u)}" -eq 0 ]] || { echo 'Run as root.' >&2; exit 1; }
for name in pds.env deploy.env authority.env; do
  [[ -f "$CONFIG/$name" && "$(stat -c %a "$CONFIG/$name")" == 600 ]] || {
    echo "$CONFIG/$name must exist with mode 600" >&2; exit 1;
  }
done
[[ -f "$PDS/compose.yaml" ]] || { echo 'Install the PDS first.' >&2; exit 1; }
port="$(sed -n 's/^PDS_LOCAL_PORT=//p' "$CONFIG/deploy.env")"
[[ "$port" =~ ^[0-9]+$ ]] || { echo 'Invalid PDS local port.' >&2; exit 1; }
base="http://127.0.0.1:$port"
curl --silent --show-error --fail "$base/xrpc/_health" >/dev/null
install -m 0755 "$SOURCE/deploy/self-host/initialize-authority.py" "$PDS/initialize-authority.py"
python3 "$PDS/initialize-authority.py" --pds-url "$base"
if [[ "${ODP_PUBLISH_CANONICAL_LEXICONS:-0}" == 1 ]]; then
  install -m 0755 "$SOURCE/deploy/self-host/publish-lexicons.py" "$PDS/publish-lexicons.py"
  install -d -m 0755 "$PDS/lexicons"
  install -m 0644 "$SOURCE"/lexicons/com/opendatingprotocol/*.json "$PDS/lexicons/"
  python3 "$PDS/publish-lexicons.py" "$PDS/lexicons" "$base"
fi
echo 'ODP dating Space authority installed. Its URI is in /etc/open-dating-protocol/space.json.'
