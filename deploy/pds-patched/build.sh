#!/usr/bin/env bash
# Builds the patched PDS image and prints its tag. The tag is the first 12 hex digits of the sha256 of the
# Dockerfile followed by patch-pds.mjs, so a tag names exactly its inputs and an existing tag needs no rebuild.
# The tag is written literally in deploy/cherry-seed/compose.yaml and deploy/self-host/install.sh;
# tests/test_patched_pds.py fails when either differs from this one.
set -Eeuo pipefail

here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
tag="odp-pds-lab:$(cat "$here/Dockerfile" "$here/patch-pds.mjs" | sha256sum | cut -c1-12)"
if ! docker image inspect "$tag" >/dev/null 2>&1; then
  docker build --quiet --tag "$tag" "$here" >/dev/null
fi
echo "$tag"
