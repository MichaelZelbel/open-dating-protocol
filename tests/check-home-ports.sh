#!/usr/bin/env bash
set -Eeuo pipefail
validator="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)/deploy/self-host/check-home-port.sh"
for port in 31338 1024 65535; do
  bash "$validator" "$port" >/dev/null
done
for port in '' abc 0 80 443 31340 31342 65536; do
  if bash "$validator" "$port" >/dev/null 2>&1; then
    echo "Unsafe PDS port was accepted: $port" >&2
    exit 1
  fi
done
