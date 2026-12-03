#!/usr/bin/env bash
# Old name of install/spaces-lab.sh (the lab moved from the Spaces alpha to the beta); kept so existing callers still work.
exec bash "$(dirname -- "${BASH_SOURCE[0]}")/spaces-lab.sh" "$@"
