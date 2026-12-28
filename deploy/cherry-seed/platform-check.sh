# Sourced first by up.sh and down.sh. Plain POSIX, so that an old bash (or another shell) reaches it and
# ends with one sentence instead of a syntax error further down. Needs bash 4.4 (empty arrays under `set -u`),
# and Linux or WSL (the scripts use docker, openssl and GNU tools as Linux has them).
case "${BASH_VERSION:-}" in
  ''|[0-3].*|4.[0-3].*)
    echo "Cherry Seed needs bash 4.4 or newer; this is ${BASH_VERSION:-not bash}. On macOS install a newer bash (brew install bash) and run it with that." >&2
    exit 1 ;;
esac
case "$(uname -s 2>/dev/null)" in
  MINGW*|MSYS*|CYGWIN*)
    echo 'Cherry Seed runs on Linux or in WSL (Windows Subsystem for Linux), not in Git Bash on Windows. Open a WSL terminal and run the command again there.' >&2
    exit 1 ;;
esac
