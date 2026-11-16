#!/usr/bin/env bash
set -Eeuo pipefail

port="${1:-}"
if [[ "$#" -ne 1 || ! "$port" =~ ^[0-9]+$ ]] ||
   (( 10#$port < 1024 || 10#$port > 65535 || 10#$port == 31340 || 10#$port == 31342 )); then
  echo 'Choose a PDS port from 1024 to 65535 other than the TLS check port 31340 and account service port 31342.' >&2
  exit 2
fi
