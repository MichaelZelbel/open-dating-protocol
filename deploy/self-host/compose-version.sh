# Sourced by the installers (install.sh, install-prerequisites.sh, install-production-authority.sh); not run on its own.
# pds.env reaches the container through compose.yaml's env_file "format: raw", which needs Docker Compose 2.30 or newer.
compose_is_recent_enough() {
  local version major minor
  version="$(docker compose version --short 2>/dev/null)" || return 1
  version="${version#v}"
  IFS=. read -r major minor _ <<<"$version"
  [[ "$major" =~ ^[0-9]+$ && "$minor" =~ ^[0-9]+$ ]] && (( major > 2 || (major == 2 && minor >= 30) ))
}
require_recent_compose() {
  compose_is_recent_enough || {
    echo "Docker Compose 2.30 or newer is required (this is $(docker compose version --short 2>/dev/null || echo unknown)); older versions change values in pds.env that contain \$, ' #' or quotes. Update the docker-compose-plugin package." >&2
    exit 1
  }
}
