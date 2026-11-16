#!/usr/bin/env bash
set -Eeuo pipefail

# The official PDS installer at this reviewed upstream commit.
# Its compose file and container tags still follow upstream updates.
UPSTREAM_COMMIT='ca6b5f015f77e4d9140614ff4d073e60e186d6d9'
INSTALLER_SHA256='7d8cbec1c76faa469ee70025b9860a24e7f279226cae20ee686fa73175884aea'
INSTALLER_URL="https://raw.githubusercontent.com/bluesky-social/pds/${UPSTREAM_COMMIT}/installer.sh"
download=''

usage() {
  cat <<'EOF'
Install the standard AT Protocol PDS using the official upstream installer.

Usage: bash install/install-pds.sh --check | --verify-source | --install

  --check          Check local tools and supported operating system.
  --verify-source  Download and verify the official installer without running it.
  --install        Verify the installer, then run it interactively as root.

This does not install Open Dating Protocol services or the Spaces alpha.
See docs/HOSTING.md for public IP, DNS, ports, and backup requirements.
EOF
}

cleanup() {
  if [[ -n "$download" && -f "$download" ]]; then
    rm -f -- "$download"
  fi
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

verify_source() {
  need curl
  need sha256sum
  need mktemp
  download="$(mktemp)"
  curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error "$INSTALLER_URL" --output "$download"
  if ! printf '%s  %s\n' "$INSTALLER_SHA256" "$download" | sha256sum --check --status; then
    printf 'The upstream installer checksum does not match. Nothing was run.\n' >&2
    return 1
  fi
  printf 'Verified official PDS installer at commit %s.\n' "$UPSTREAM_COMMIT"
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
    if [[ -e /pds ]] || systemctl list-unit-files pds.service --no-legend 2>/dev/null | grep -q '^pds.service'; then
      printf 'A PDS installation appears to exist. Use the official PDS update guide instead.\n' >&2
      exit 1
    fi
    verify_source
    printf 'Starting the official interactive PDS installer. It will change this server and may install Docker.\n'
    if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
      bash "$download"
    else
      sudo bash "$download"
    fi
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac
