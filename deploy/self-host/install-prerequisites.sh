#!/usr/bin/env bash
set -Eeuo pipefail

# Install everything a complete ODP home needs that a fresh server lacks:
# Docker Engine with the Compose plugin, Node 24, Caddy, Python 3 and the small
# tools the installers call. Supported: Ubuntu 24.04 and Debian 12.
# Idempotent: anything already present and recent enough is left alone.
#
# Trust: apt repository signing keys are accepted only when the fetched key file
# contains the exact fingerprint pinned here, and the keyring written for apt holds
# only that key. Node is downloaded from nodejs.org as a fixed version whose
# SHA-256 is pinned here. Update these pins together with a reviewed change.
DOCKER_KEY_FPR='9DC858229FC7DD38854AE2D88D81803C0EBFCD88'
CADDY_KEY_FPR='65760C51EDEA2017CEA2CA15155B6D79CA56EA34'
NODE_VERSION='24.22.3'
NODE_SHA256_X64='4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb'
NODE_SHA256_ARM64='6e51a2ada00f0011cc266f65d98922b403d7ad88f809ca2aa615a5fe1ce6e86c'
NODE_ROOT='/opt/odp-node'

log() { printf '==> %s\n' "$*"; }
die() { printf '%s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage: sudo bash deploy/self-host/install-prerequisites.sh [--check | --base-only]

Installs Docker Engine + Compose plugin (Docker's apt repository), Node 24 (pinned
official tarball), Caddy (Caddy's apt repository, left stopped), Python 3, acl, curl,
OpenSSL and the other tools the Open Dating Protocol installers call.
Ubuntu 24.04 and Debian 12 only. --check lists what is missing and changes nothing;
--base-only installs just the small base tools (Python 3, curl, OpenSSL and so on).
EOF
}

detect_os() {
  [[ -r /etc/os-release ]] || die 'Cannot read /etc/os-release.'
  # shellcheck disable=SC1091
  . /etc/os-release
  case "${ID:-}:${VERSION_ID:-}" in
    ubuntu:24.04) distro=ubuntu ;;
    debian:12) distro=debian ;;
    *) distro=''; return 1 ;;
  esac
  codename="${VERSION_CODENAME:?}"
}

apt_get() {
  local log=/var/log/odp-install.log
  DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 -o Dpkg::Use-Pty=0     -o Dpkg::Options::=--force-confold -o Dpkg::Options::=--force-confdef -y "$@" >>"$log" 2>&1 || {
    tail -n 30 "$log" >&2; die "apt-get $1 failed (full output in $log)."
  }
}

# fetch_apt_key URL FINGERPRINT DESTINATION: keep only the key with that exact fingerprint.
fetch_apt_key() {
  local url="$1" fpr="$2" dest="$3" tmp home
  tmp="$(mktemp)"; home="$(mktemp -d)"
  curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 "$url" -o "$tmp"
  GNUPGHOME="$home" gpg --batch --quiet --import "$tmp" 2>/dev/null || true
  # Only a primary key fingerprint counts: gpg also lists subkeys, and exporting by a subkey
  # fingerprint would install the whole (attacker-chosen) primary key that carries it.
  if ! GNUPGHOME="$home" gpg --batch --with-colons --fingerprint 2>/dev/null |
       awk -F: '$1=="pub"{p=1;next} $1=="fpr"&&p{print $10;p=0;next} $1=="sub"||$1=="sec"{p=0}' | grep -qx "$fpr"; then
    rm -rf "$tmp" "$home"
    die "Refusing the signing key from $url: it does not contain the expected fingerprint $fpr."
  fi
  install -d -m 0755 "$(dirname "$dest")"
  GNUPGHOME="$home" gpg --batch --export "$fpr" >"$dest.new"
  [[ -s "$dest.new" ]] || { rm -rf "$tmp" "$home" "$dest.new"; die "Could not export key $fpr."; }
  chmod 0644 "$dest.new"; mv "$dest.new" "$dest"
  rm -rf "$tmp" "$home"
}

compose_is_recent_enough() {
  # pds.env is handed to the container with env_file "format: raw", which needs Compose 2.30 or newer.
  local version major minor
  version="$(docker compose version --short 2>/dev/null)" || return 1
  version="${version#v}"
  IFS=. read -r major minor _ <<<"$version"
  [[ "$major" =~ ^[0-9]+$ && "$minor" =~ ^[0-9]+$ ]] && (( major > 2 || (major == 2 && minor >= 30) ))
}

missing_list() {
  local item
  for item in docker node npm caddy python3 systemctl curl setfacl useradd openssl flock tar sha256sum gpg dig; do
    command -v "$item" >/dev/null 2>&1 || printf '%s\n' "$item"
  done
  if command -v docker >/dev/null 2>&1 && ! compose_is_recent_enough; then echo 'docker-compose-plugin (2.30 or newer)'; fi
  if command -v node >/dev/null 2>&1 && [[ "$(node -p 'process.versions.node.split(".")[0]')" -lt 24 ]]; then echo 'node>=24'; fi
}

install_docker() {
  if command -v docker >/dev/null 2>&1 && compose_is_recent_enough; then
    log 'Docker with Compose (2.30 or newer) is already installed.'
  else
    log 'Installing Docker Engine and the Compose plugin from Docker'"'"'s apt repository.'
    fetch_apt_key "https://download.docker.com/linux/${distro}/gpg" "$DOCKER_KEY_FPR" /etc/apt/keyrings/docker.gpg
    printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/%s %s stable\n' \
      "$(dpkg --print-architecture)" "$distro" "$codename" >/etc/apt/sources.list.d/docker.list
    apt_get update
    apt_get install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  fi
  systemctl enable --now docker.service >/dev/null 2>&1 || true
  for _ in {1..30}; do docker info >/dev/null 2>&1 && return 0; sleep 1; done
  die 'Docker was installed but its service did not start.'
}

install_node() {
  if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 &&
     [[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 24 ]]; then
    log "Node $(node -v) is already installed."
    return
  fi
  local arch sha tarball url dir tmp
  case "$(uname -m)" in
    x86_64) arch=x64; sha="$NODE_SHA256_X64" ;;
    aarch64|arm64) arch=arm64; sha="$NODE_SHA256_ARM64" ;;
    *) die "No pinned Node download for $(uname -m)." ;;
  esac
  tarball="node-v${NODE_VERSION}-linux-${arch}.tar.xz"
  url="https://nodejs.org/dist/v${NODE_VERSION}/${tarball}"
  dir="$NODE_ROOT/v${NODE_VERSION}"
  log "Installing Node ${NODE_VERSION} (checksum-pinned official tarball)."
  tmp="$(mktemp -d)"
  curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 "$url" -o "$tmp/$tarball"
  [[ "$(sha256sum "$tmp/$tarball" | cut -d' ' -f1)" == "$sha" ]] || { rm -rf "$tmp"; die "Checksum mismatch for $tarball; refusing to install it."; }
  rm -rf "$dir"; install -d -m 0755 "$dir"
  tar -xJf "$tmp/$tarball" -C "$dir" --strip-components=1
  rm -rf "$tmp"
  ln -sfn "$dir/bin/node" /usr/local/bin/node
  ln -sfn "$dir/bin/npm" /usr/local/bin/npm
  ln -sfn "$dir/bin/npx" /usr/local/bin/npx
  hash -r
  [[ "$(node -p 'process.versions.node')" == "$NODE_VERSION" ]] || die 'Node did not install correctly.'
}

install_caddy() {
  if command -v caddy >/dev/null 2>&1; then
    log 'Caddy is already installed.'
    return
  fi
  log 'Installing Caddy from the official Caddy apt repository.'
  fetch_apt_key 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' "$CADDY_KEY_FPR" /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  printf 'deb [signed-by=/usr/share/keyrings/caddy-stable-archive-keyring.gpg] https://dl.cloudsmith.io/public/caddy/stable/deb/debian any-version main\n' \
    >/etc/apt/sources.list.d/caddy-stable.list
  apt_get update
  apt_get install caddy
  # The package starts its own caddy.service on ports 80/443. ODP runs a dedicated
  # odp-caddy service with its own configuration, so the stock one must stay off.
  systemctl disable --now caddy.service >/dev/null 2>&1 || true
}

main() {
  local check=false base_only=false
  case "${1:-}" in
    --help|-h) usage; exit 0 ;;
    --check) check=true ;;
    --base-only) base_only=true ;;
    '') ;;
    *) usage >&2; exit 2 ;;
  esac
  [[ "$(uname -s)" == Linux ]] || die 'Linux is required.'
  if $check; then
    local list; list="$(missing_list | tr '\n' ' ')"
    if [[ -z "$list" ]]; then echo 'Nothing is missing.'; else echo "Missing: $list"; fi
    exit 0
  fi
  [[ "${EUID:-$(id -u)}" -eq 0 ]] || die 'Run as root (sudo).'
  if ! detect_os; then
    local list; list="$(missing_list | tr '\n' ' ')"
    [[ -z "$list" ]] && { log 'Unsupported distribution, but every prerequisite is already present.'; exit 0; }
    die "Automatic prerequisite installation supports Ubuntu 24.04 and Debian 12 only. Still missing: ${list}"
  fi
  log 'Installing base packages.'
  apt_get update
  apt_get install ca-certificates curl gnupg openssl python3 acl tar xz-utils util-linux coreutils \
    iproute2 passwd bind9-dnsutils git age
  $base_only && exit 0
  install_docker
  install_node
  install_caddy
  log 'Prerequisites are in place.'
}

main "$@"
