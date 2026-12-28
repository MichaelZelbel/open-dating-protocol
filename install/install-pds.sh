#!/usr/bin/env bash
set -Eeuo pipefail

# Review the installer, Compose template and pdsadmin scripts together when changing this pin.
UPSTREAM_COMMIT='ca6b5f015f77e4d9140614ff4d073e60e186d6d9'
UPSTREAM_URL="https://raw.githubusercontent.com/bluesky-social/pds/${UPSTREAM_COMMIT}"
download=''

usage() {
  cat <<'EOF'
Install the standard AT Protocol PDS using the official upstream installer.

Usage: bash install/install-pds.sh --check | --verify-source | --install

  --check          Check local tools and supported operating system.
  --verify-source  Verify the installer and its bundled files without running them.
  --install        Verify the bundle, then run the installer interactively as root.

This does not install Open Dating Protocol services or the Spaces lab.
See docs/HOSTING.md for public IP, DNS, ports, and backup requirements.
EOF
}

cleanup() {
  [[ -n "$download" ]] || return 0
  if [[ -d "$download/pdsadmin" ]]; then
    rm -f -- "$download/pdsadmin/"*
    rmdir -- "$download/pdsadmin"
  fi
  rm -f -- "$download/"*
  rmdir -- "$download"
}
trap cleanup EXIT

need() {
  if ! command -v "$1" >/dev/null 2>&1; then
    printf 'Missing required command: %s\n' "$1" >&2
    return 1
  fi
}

check_platform() {
  if [[ "$(uname -s)" != 'Linux' ]]; then
    printf 'This installer supports Linux servers only.\n' >&2
    return 1
  fi
  if [[ ! -r /etc/os-release ]]; then
    printf 'Cannot read /etc/os-release.\n' >&2
    return 1
  fi
  # shellcheck disable=SC1091
  . /etc/os-release
  case "${ID:-}:${VERSION_ID:-}" in
    ubuntu:22.04|ubuntu:24.04|ubuntu:26.04|debian:11|debian:12|debian:13) ;;
    *)
      printf 'The official installer supports Ubuntu 22.04/24.04/26.04 and Debian 11/12/13. Found %s %s.\n' "${ID:-unknown}" "${VERSION_ID:-unknown}" >&2
      return 1
      ;;
  esac
  if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
    need sudo
  fi
  need systemctl
  printf 'Local check passed. Public IPv4, DNS, inbound ports 80 and 443, and a free web server port still need checking.\n'
}

download_verified() {
  local checksum="$1" name="$2"
  curl --disable --proto '=https' --proto-redir '=https' --tlsv1.2 --fail --location --silent --show-error --retry 5 --retry-connrefused --connect-timeout 20 \
    --max-time 60 "$UPSTREAM_URL/$name" --output "$download/$name"
  if ! printf '%s  %s\n' "$checksum" "$download/$name" | sha256sum --check --status; then
    printf 'The upstream checksum for %s does not match. Nothing was run.\n' "$name" >&2
    return 1
  fi
}

# Only adapt exact lines in the checked upstream files. A change to the expected
# upstream layout must stop the installation until the wrapper has been reviewed.
replace_line() {
  local file="$1" expected="$2" replacement="$3" count="${4:-1}"
  if ! ODP_EXPECTED_LINE="$expected" ODP_REPLACEMENT_LINE="$replacement" awk -v count="$count" '
    $0 == ENVIRON["ODP_EXPECTED_LINE"] { print ENVIRON["ODP_REPLACEMENT_LINE"]; found++; next }
    { print }
    END { if (found != count) exit 1 }
  ' "$file" > "$file.rewrite"; then
    printf 'The upstream layout for %s does not match. Nothing was run.\n' "${file##*/}" >&2
    return 1
  fi
  mv -- "$file.rewrite" "$file"
}

# These shell fragments expand when the staged installer runs.
# shellcheck disable=SC1003,SC2016
prepare_upstream_bundle() {
  local upstream_main='https://raw.githubusercontent.com/bluesky-social/pds/main'
  replace_line "$download/installer.sh" "COMPOSE_URL=\"$upstream_main/compose.yaml\"" \
    'COMPOSE_URL="file://${BASH_SOURCE[0]%/*}/compose.yaml"'
  replace_line "$download/installer.sh" "PDSADMIN_URL=\"$upstream_main/pdsadmin.sh\"" \
    'PDSADMIN_URL="file://${BASH_SOURCE[0]%/*}/pdsadmin.sh"'
  replace_line "$download/installer.sh" '  curl \' '  curl --disable --proto "=file" \' 2
  replace_line "$download/installer.sh" '  # Download and install pdsadmin.' \
    '  # Install the verified command bundle before exposing pdsadmin.
  install -d -m 0755 /usr/local/lib/odp-pdsadmin
  install -m 0644 -- "${BASH_SOURCE[0]%/*}/pdsadmin/"*.sh "${BASH_SOURCE[0]%/*}/compose.yaml" /usr/local/lib/odp-pdsadmin/'
  replace_line "$download/pdsadmin.sh" "PDSADMIN_BASE_URL=\"$upstream_main/pdsadmin\"" \
    'PDSADMIN_BASE_URL="file:///usr/local/lib/odp-pdsadmin"'
  replace_line "$download/pdsadmin.sh" 'COMMAND="${1:-help}"' \
    'COMMAND="${1:-help}"
case "$COMMAND" in
  account|create-invite-code|help|request-crawl|update) ;;
  *) echo "ERROR: Unknown pdsadmin command"; exit 2 ;;
esac'
  replace_line "$download/pdsadmin.sh" \
    'if ! curl --fail --silent --show-error --location --output "${SCRIPT_FILE}" "${SCRIPT_URL}"; then' \
    'if ! curl --disable --proto "=file" --fail --silent --show-error --output "${SCRIPT_FILE}" "${SCRIPT_URL}"; then'
  replace_line "$download/pdsadmin/update.sh" "COMPOSE_URL=\"$upstream_main/compose.yaml\"" \
    'COMPOSE_URL="file:///usr/local/lib/odp-pdsadmin/compose.yaml"'
  replace_line "$download/pdsadmin/update.sh" 'curl \' 'curl --disable --proto "=file" \'

  local script
  for script in "$download/"*.sh "$download/pdsadmin/"*.sh; do bash -n "$script"; done
}

verify_source() {
  local command checksum name
  for command in curl sha256sum mktemp awk; do need "$command"; done
  download="$(mktemp -d /tmp/odp-pds.XXXXXXXX)"
  mkdir -- "$download/pdsadmin"
  while read -r checksum name; do
    download_verified "$checksum" "$name"
  done <<'CHECKSUMS'
7d8cbec1c76faa469ee70025b9860a24e7f279226cae20ee686fa73175884aea installer.sh
92c6bd39d4472c6185577228c2396c376272bff927140ad3aeb2dfacd726216f compose.yaml
82d6b3684e2af658712651143e1d0ccd23476aa80cea0b183b04717bd6893512 pdsadmin.sh
1fee389edb8187c0b8c2c9f9e7b103f9ac66d768f8202cbca2a8461ad3acbf75 pdsadmin/account.sh
b4b2241a928567fa8522755d6766dc83f034ff923df2fc1ab67a81a4f9654466 pdsadmin/create-invite-code.sh
e7043bd7f3ae29ab7fdab9c19f8ae3d18ebf25d2eacef8245f79a31ade1c2d28 pdsadmin/help.sh
cf3392c5f258feb1aa86a7eb0082116c9efd5985066c0753ab16fcbd98724225 pdsadmin/request-crawl.sh
c7d9270e5acec0d69fca7f7f10493fcd5dcbf3026604e41c44622719bdca38b5 pdsadmin/update.sh
CHECKSUMS
  prepare_upstream_bundle
  printf 'Verified official PDS installer and command bundle at commit %s.\n' "$UPSTREAM_COMMIT"
}

case "${1:-}" in
  --help|-h)
    usage
    ;;
  --check)
    [[ "$#" -eq 1 ]] || { usage >&2; exit 2; }
    check_platform
    ;;
  --verify-source)
    [[ "$#" -eq 1 ]] || { usage >&2; exit 2; }
    verify_source
    ;;
  --install)
    [[ "$#" -eq 1 ]] || { usage >&2; exit 2; }
    check_platform
    # Keep the verified files root-owned from download to execution.
    if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
      exec sudo bash "$(realpath -- "${BASH_SOURCE[0]}")" --install
    fi
    if [[ -e /pds ]] || systemctl list-unit-files pds.service --no-legend 2>/dev/null | grep -q '^pds.service'; then
      printf 'A PDS installation appears to exist. Use the official PDS update guide instead.\n' >&2
      exit 1
    fi
    verify_source
    printf 'Starting the official interactive PDS installer. It will change this server and may install Docker.\n'
    bash "$download/installer.sh"
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac
