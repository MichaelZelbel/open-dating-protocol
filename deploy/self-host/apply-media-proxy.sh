#!/usr/bin/env bash
set -euo pipefail

candidate=${1:?Pass the reviewed Caddy site snippet}
source=/opt/open-dating-protocol-pds/integrations/pds.opendatingprotocol.com.caddy
site=/etc/caddy/godspeed-addons/open-dating-protocol.caddy
caddy=/root/godspeed/.godspeed/integrated-runtime/runtime/caddy-2.11.4/caddy
config=/root/godspeed/.godspeed/integrated-runtime/https/Caddyfile
test -f "$candidate" && test -f "$source" && test -f "$site" && test -x "$caddy" && test -f "$config"

backup=$(mktemp -d /tmp/odp-media-proxy.XXXXXX)
cp -p "$source" "$backup/source.caddy"
cp -p "$site" "$backup/site.caddy"
rollback() {
  cp -p "$backup/source.caddy" "$source"
  cp -p "$backup/site.caddy" "$site"
  "$caddy" reload --config "$config" --adapter caddyfile || true
}
trap rollback ERR
install -m 0644 "$candidate" "$source"
install -m 0644 "$candidate" "$site"
"$caddy" validate --config "$config" --adapter caddyfile
"$caddy" reload --config "$config" --adapter caddyfile
trap - ERR
printf 'Proxy updated; rollback copy: %s\n' "$backup"
