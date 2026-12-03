#!/usr/bin/env bash
# Rehearses docs/LIVE-MOVE-TO-BETA.md for one home on COPIES: restores the home's backup into an alpha lab, rebuilds its
# real DIDs in a private PLC from their public operation logs, switches the alpha off, starts a fresh beta home on the
# same hostname and moves every account. Needs Linux, Docker and root (the restored data holds the home's secrets, so
# everything lives in one 0700 directory that is shredded at the end). It never talks to a live home or to plc.directory:
# the lab network has no outbound access, and the plc logs are read beforehand with plain GET requests.
#
#   sudo bash demo/live-move-rehearsal.sh HOME --restore DIR --plc-logs DIR --secrets DIR [--keep-failed]
#
#   HOME        A (the public home) or B (Cherishly's home)
#   --restore   a directory with A/ and/or B/, each a backup extracted as it was archived (pds/, examples/, admission/, open-dating-protocol/)
#   --plc-logs  a directory with audit-<id>.json, one per did:plc, from https://plc.directory/<did>/log/audit
#   --secrets   a directory with managed-secrets.json ({did: {password, recoveryKeyHex}}) and extra-secrets.json
#               ({"bAuthorityRecoveryKey": hex}); read only, copied into the 0700 work directory
set -Eeuo pipefail

usage() { sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
home="${1:-}"; shift || true
[[ "$home" == A || "$home" == B ]] || usage
restore=''; plc_logs=''; secrets=''; keep_failed=false
while (($#)); do
  case "$1" in
    --restore) restore="$(realpath "$2")"; shift 2 ;;
    --plc-logs) plc_logs="$(realpath "$2")"; shift 2 ;;
    --secrets) secrets="$(realpath "$2")"; shift 2 ;;
    --keep-failed) keep_failed=true; shift ;;
    *) usage ;;
  esac
done
[[ -d "$restore/$home/pds" && -d "$plc_logs" && -d "$secrets" ]] || usage
[[ "$(id -u)" -eq 0 ]] || { echo 'Run as root: the restored data is the home secrets.' >&2; exit 1; }

here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ALPHA_IMAGE='ghcr.io/bluesky-social/atproto@sha256:70073bb96e55cfd967af0a10fcade42f0c85c1c372c81a61ee3f32601d14a741'
BETA_IMAGE="$(bash "$here/../deploy/pds-patched/build.sh")"
for image in "$ALPHA_IMAGE" "$BETA_IMAGE" odp-plc-lab:29f1a70 postgres@sha256:81e77a4833487b8132fe4b00bedd39dc3f74b8641e387f19312a48f7de218c2e; do
  docker image inspect "$image" >/dev/null 2>&1 || {
    if [[ "$image" == odp-plc-lab:29f1a70 ]]; then
      docker build --quiet --tag "$image" --file packages/server/Dockerfile \
        'https://github.com/did-method-plc/did-method-plc.git#29f1a70ee9f6f80a25946cac103b2f745e371334' >/dev/null
    else docker pull --quiet "$image" >/dev/null; fi; }
done

host="$(sed -n 's/^PDS_HOSTNAME=//p' "$restore/$home/open-dating-protocol/pds.env")"
[[ -n "$host" ]] || { echo 'The backup has no PDS_HOSTNAME.' >&2; exit 1; }
parent="${LM_PARENT:-/root/odp-o3}"
install -d -m 0700 "$parent"
work="$(mktemp -d "$parent/run-$home.XXXXXXXX")"
chmod 0700 "$work"
project="odp-lm-$(echo "$home" | tr A-Z a-z)-$(openssl rand -hex 4)"
export LM_WORK="$work" LM_TLS_DIR="$work/tls" LM_PG_PASSWORD="$(openssl rand -hex 24)" LM_ALPHA_IMAGE="$ALPHA_IMAGE" LM_BETA_IMAGE="$BETA_IMAGE" LM_HOME="$home"
compose=(docker compose --progress quiet --project-name "$project" --file "$here/live-move-compose.yaml" --file "$work/aliases.yaml")
status=failed
cleanup() {
  local code=$?
  trap - EXIT
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  if [[ "$status" == ok || "$keep_failed" != true ]]; then
    find "$work" -type f -exec shred -u {} + 2>/dev/null || true
    rm -rf -- "$work"
  else
    echo "Kept $work for inspection (it holds the home's secrets): shred it when done." >&2
  fi
  exit "$code"
}
trap cleanup EXIT

echo "== $home: $host, project $project, work directory $work"
cp -a "$restore/$home/pds" "$work/alpha-data"
cp -a "$restore/$home/open-dating-protocol" "$work/config"
[[ ! -d "$restore/$home/examples" ]] || cp -a "$restore/$home/examples" "$work/examples"
[[ ! -d "$restore/$home/admission" ]] || cp -a "$restore/$home/admission" "$work/admission"
install -d -m 0700 "$work/plc" "$work/secrets" "$work/exports" "$work/beta-data" "$LM_TLS_DIR"
cp "$plc_logs"/audit-*.json "$work/plc/"
cp "$secrets"/*.json "$work/secrets/"
chown -R 1000:1000 "$work/alpha-data" "$work/beta-data"

# Settings: the restored ones, without outbound mail; the beta gets its own fresh secrets and rotation key.
grep -v -E '^(PDS_EMAIL_SMTP_URL|PDS_EMAIL_FROM_ADDRESS|PDS_DID_PLC_URL|PDS_CRAWLERS)=' "$work/config/pds.env" >"$work/alpha.env"
{ grep -v -E '^(PDS_JWT_SECRET|PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX|PDS_SPACES_MIGRATION)=' "$work/alpha.env"
  echo "PDS_JWT_SECRET=$(openssl rand -hex 32)"
  echo "PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX=$(openssl rand -hex 32)"
  echo 'PDS_SPACES_MIGRATION=enabled'; } >"$work/beta.env"
chmod 0600 "$work"/*.env

# Every hostname the lab serves: the home, and each account's handle (the did:web examples publish their documents there).
python3 - "$work" "$host" <<'PY'
import sqlite3, sys
work, host = sys.argv[1:3]
db = sqlite3.connect(f'file:{work}/alpha-data/account.sqlite?mode=ro', uri=True)
names = sorted({host} | {row[0] for row in db.execute('select handle from actor')})
open(f'{work}/aliases.yaml', 'w').write('services:\n  scenario:\n    networks:\n      default:\n        aliases:\n' + ''.join(f'          - {n}\n' for n in names))
open(f'{work}/hostname', 'w').write(host)
PY
san="DNS:$host,DNS:*.$host"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$host" -addext "subjectAltName=$san" \
  -keyout "$LM_TLS_DIR/key.pem" -out "$LM_TLS_DIR/cert.pem" >/dev/null 2>&1
chmod 755 "$LM_TLS_DIR"; chmod 644 "$LM_TLS_DIR/cert.pem"; chmod 600 "$LM_TLS_DIR/key.pem"

scenario() { # mode upstream
  "${compose[@]}" run --rm --no-deps --use-aliases -e "LM_MODE=$1" -e "LM_UPSTREAM=${2:-}" scenario
}

"${compose[@]}" up --detach pg plc
[[ "$(docker network inspect --format '{{.Internal}}' "${project}_default")" == true ]] || { echo 'The lab needs an internal network.' >&2; exit 1; }
scenario replay
"${compose[@]}" up --detach pds-alpha
start_moving="$(date +%s)"
scenario prepare pds-alpha
# The alpha is switched off here, as on the live host: its data directory is kept, untouched, for the rollback.
"${compose[@]}" stop pds-alpha >/dev/null
stopped_alpha="$(date +%s)"
"${compose[@]}" up --detach pds-beta
scenario import pds-beta
# The authority setup step of install-authority.sh, on the moved authority (it must find the account and its Space, not make new ones).
docker image inspect node:22.19.0-bookworm >/dev/null 2>&1 || docker pull --quiet node:22.19.0-bookworm >/dev/null
docker run --rm --network "container:$("${compose[@]}" ps -q pds-beta)" -v "$work/config:/cfg" -v "$here/..:/src:ro" node:22.19.0-bookworm   python3 /src/deploy/self-host/initialize-authority.py --pds-url http://127.0.0.1:3000 --pds-env /cfg/pds.env --authority-env /cfg/authority.env --config-out /cfg/space.json
grep -q '"spaceUri": "at:space/' "$work/config/space.json" || { echo 'space.json is not in the beta form.' >&2; exit 1; }
[[ "$home" != A ]] || scenario examples pds-beta
end_moving="$(date +%s)"
echo "== the home was unavailable from the alpha stop to the last check: $((end_moving - stopped_alpha)) s (export before it took $((stopped_alpha - start_moving)) s)"
scenario rollback pds-beta
# The rollback of the whole move: the beta is switched off and the alpha starts again on its untouched data directory.
"${compose[@]}" stop pds-beta >/dev/null
"${compose[@]}" up --detach pds-alpha
scenario alpha-again pds-alpha
status=ok
echo "== $home rehearsal passed"
