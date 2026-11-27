#!/usr/bin/env bash
set -Eeuo pipefail

run_user="$(id -u):$(id -g)"
# Rootless Docker maps the host user to root inside the container, so the host ids would be a stranger
# there and could not read the root-only key the script just made; root in the container is the same user.
docker_security="$(docker info --format '{{join .SecurityOptions " "}}' 2>/dev/null || true)"
if [[ "$docker_security" == *rootless* ]]; then run_user=0:0; fi

keep=false stop=false
case "${1:-}" in
  '') ;;
  --keep) keep=true ;;
  --stop) stop=true ;;
  *) keep=bad ;;
esac
if [[ $# -gt 1 || "$keep" == bad ]]; then
  echo 'Usage: bash demo/run.sh [--keep | --stop]' >&2
  exit 2
fi
keep_marker="${TMPDIR:-/tmp}/odp-demo-keep-$(id -u).env"

for tool in docker openssl node git; do
  command -v "$tool" >/dev/null || { echo "The two-home demo requires $tool." >&2; exit 1; }
done
docker compose version >/dev/null

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd -- "$root/.." && pwd)"
seed="$repo/deploy/cherry-seed"

# Name, app id and look of the three Cherry Seed instances; the first two use home A, the third home B.
instances=("Cherry Seed:cherry-seed:cherry-seed" "City Walks:city-walks:harbour" "World Hangouts:world-hangouts:meadow")
instance_field() { local IFS=:; local -a parts=($1); echo "${parts[$2]}"; }
slug_of() { instance_field "$1" 1; }

if [[ "$stop" == true ]]; then
  [[ -e "$keep_marker" ]] || { echo 'No kept demo to stop.' >&2; exit 1; }
  # shellcheck disable=SC1090
  source "$keep_marker"
  failed=0
  for instance in "${instances[@]}"; do
    XDG_STATE_HOME="$work/keep-state" bash "$seed/down.sh" --name "$(instance_field "$instance" 0)" || failed=1
  done
  [[ "$failed" == 0 ]] || { echo 'A kept instance could not be removed; run --stop again.' >&2; exit 1; }
  [[ "$work" == "${TMPDIR:-/tmp}"/odp-two-homes.* ]] && rm -rf -- "$work"
  rm -f -- "$keep_marker"
  exit 0
fi

if [[ "$keep" == true ]]; then
  # up.sh and down.sh name their Compose project after the app, so a person's own instance of the same name would be removed.
  [[ ! -e "$keep_marker" ]] || { echo 'A kept demo is already running; remove it first with: bash demo/run.sh --stop' >&2; exit 1; }
  for instance in "${instances[@]}"; do
    if [[ -n "$(docker ps --all --quiet --filter "label=com.docker.compose.project=cherry-seed-$(slug_of "$instance")")" ]]; then
      echo "An instance named \"$(instance_field "$instance" 0)\" already exists; --keep would replace it. Remove it with: bash deploy/cherry-seed/down.sh --name \"$(instance_field "$instance" 0)\"" >&2
      exit 1
    fi
  done
fi

work="$(mktemp -d "${TMPDIR:-/tmp}/odp-two-homes.XXXXXXXX")"
export ODP_DEMO_TLS_DIR="$work/tls" ODP_DEMO_STATE_DIR="$work/state" ODP_DEMO_HANDSHAKE_DIR="$work/handshake"
mkdir -m 755 "$ODP_DEMO_TLS_DIR" "$ODP_DEMO_HANDSHAKE_DIR"
mkdir -m 700 "$ODP_DEMO_STATE_DIR"
chmod 755 "$work"
# A cache of the functions' Deno modules, not state: it is filled before the lab network exists, so nothing is
# downloaded while the demo runs.
export ODP_DEMO_DENO_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/odp-demo/deno"
mkdir -p "$ODP_DEMO_DENO_CACHE"

project="odp-two-homes-$(openssl rand -hex 6)"
export ODP_DEMO_LAB_NETWORK="${project}_default"
compose=(docker compose --progress quiet --project-name "$project" --file "$root/compose.yaml")

instance_project() { echo "$project-$(slug_of "$1")"; }
export XDG_STATE_HOME="$ODP_DEMO_STATE_DIR"
instance_compose() {
  local slug; slug="$(slug_of "$1")"
  export CS_STATE_DIR="$ODP_DEMO_STATE_DIR/cherry-seed/$slug"
  docker compose --progress quiet --project-name "$(instance_project "$1")" --file "$seed/compose.yaml" \
    --file "$root/instance.override.yaml" --env-file "$CS_STATE_DIR/instance.env" "${@:2}"
}
export CS_FUNCTIONS_SUPABASE_URL=https://supabase.test:8443
export CS_APP_IMAGE_TAG
CS_APP_IMAGE_TAG="$(git -C "$repo" rev-parse --short=12 HEAD:apps/cherry-seed 2>/dev/null || echo local)"

teardown_lab() {
  local code=0
  docker rm --force "$project-warm" >/dev/null 2>&1 || true
  for instance in "${instances[@]}"; do
    if [[ -e "$ODP_DEMO_STATE_DIR/cherry-seed/$(slug_of "$instance")/instance.env" ]]; then
      instance_compose "$instance" down --volumes --remove-orphans >/dev/null || code=1
    fi
  done
  "${compose[@]}" down --volumes --remove-orphans >/dev/null || code=1
  for name in "$project" "$project"-*; do
    left="$(docker ps --all --quiet --filter "label=com.docker.compose.project=$name"
      docker network ls --quiet --filter "label=com.docker.compose.project=$name"
      docker volume ls --quiet --filter "label=com.docker.compose.project=$name")"
    [[ -z "$left" ]] || { echo "Something of $name is left behind." >&2; code=1; }
  done
  return "$code"
}

cleanup() {
  local code=$?
  trap - EXIT
  if [[ "$keep" == kept ]]; then exit "$code"; fi
  teardown_lab || code=1
  [[ "$work" == "${TMPDIR:-/tmp}/odp-two-homes."* ]] && rm -rf -- "$work"
  exit "$code"
}

export ODP_DEMO_PG_PASSWORD="$(openssl rand -hex 24)"
export ODP_DEMO_JWT_A="$(openssl rand -hex 32)" ODP_DEMO_JWT_B="$(openssl rand -hex 32)"
export ODP_DEMO_ADMIN_A="$(openssl rand -hex 32)" ODP_DEMO_ADMIN_B="$(openssl rand -hex 32)"
export ODP_DEMO_PLC_A="$(openssl rand -hex 32)" ODP_DEMO_PLC_B="$(openssl rand -hex 32)"
trap cleanup EXIT

# One short-lived lab certificate authority signs the one certificate every lab name uses. Everything trusts only this
# authority, whose key is deleted at once. The setting that allows local requests is confined to the internal networks.
sans='DNS:supabase.test,DNS:accounts-a.odp.test,DNS:accounts-b.odp.test,DNS:pds-a.odp.test,DNS:pds-b.odp.test'
for instance in "${instances[@]}"; do
  sans+=",DNS:supabase-$(slug_of "$instance").odp.test,DNS:$(slug_of "$instance").odp.test"
done
tls="$ODP_DEMO_TLS_DIR"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=odp-demo-lab-ca \
  -keyout "$tls/ca-key.pem" -out "$tls/ca.pem" >/dev/null 2>&1
openssl req -newkey rsa:2048 -nodes -subj /CN=supabase.test -keyout "$tls/key.pem" -out "$tls/server.csr" >/dev/null 2>&1
openssl x509 -req -in "$tls/server.csr" -CA "$tls/ca.pem" -CAkey "$tls/ca-key.pem" -CAcreateserial -days 1 \
  -extfile <(printf 'subjectAltName=%s\nbasicConstraints=CA:FALSE\n' "$sans") -out "$tls/cert.pem" >/dev/null 2>&1
rm -- "$tls/ca-key.pem" "$tls/server.csr" "$tls/ca.srl"
chmod 644 "$tls/ca.pem" "$tls/cert.pem"
chmod 600 "$tls/key.pem"

images="$("${compose[@]}" config --images | sort -u)"
while IFS= read -r image; do
  if docker image inspect "$image" >/dev/null 2>&1; then continue; fi
  if [[ "$image" == odp-plc-lab:29f1a70 ]]; then
    docker build --quiet --tag "$image" --file packages/server/Dockerfile \
      'https://github.com/did-method-plc/did-method-plc.git#29f1a70ee9f6f80a25946cac103b2f745e371334' >/dev/null
  elif [[ "$image" == odp-pds-lab:* ]]; then
    bash "$root/../deploy/pds-patched/build.sh" >/dev/null
  else
    docker pull "$image" >/dev/null
  fi
done <<< "$images"

for instance in "${instances[@]}"; do
  slug="$(slug_of "$instance")"
  node "$seed/lib.mjs" init --name "${instance%%:*}" --app-id "$slug" --look "$(instance_field "$instance" 2)" \
    --port 3000 --api-port 54321 --with-home >/dev/null
  state="$ODP_DEMO_STATE_DIR/cherry-seed/$slug"
  mkdir "$state/tls"
  cp "$tls/ca.pem" "$tls/cert.pem" "$tls/key.pem" "$state/tls/"
  chmod 644 "$state/tls/key.pem"
done
# The app and migration images are the same for every instance, so the first builds them for all.
instance_compose "${instances[0]}" build app migrate >/dev/null
while IFS= read -r image; do
  docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image" >/dev/null
done < <(instance_compose "${instances[0]}" config --images | sort -u)

# The functions download their modules the first time they run. Do it once, here, on an ordinary network; the
# instances' functions then run from this cache on networks without any route out.
functions_image="$(instance_compose "${instances[0]}" config --images | grep edge-runtime)"
docker run --detach --name "$project-warm" --publish 127.0.0.1::9000 \
  --env VERIFY_JWT=false --env SUPABASE_URL=http://warm.invalid --env SUPABASE_ANON_KEY=x --env SUPABASE_SERVICE_ROLE_KEY=x \
  --volume "$seed/functions-main:/home/deno/functions/main:ro" \
  --volume "$repo/apps/cherry-seed/supabase/functions/odp-bind:/home/deno/functions/odp-bind:ro" \
  --volume "$repo/apps/cherry-seed/supabase/functions/odp-managed:/home/deno/functions/odp-managed:ro" \
  --volume "$repo/apps/cherry-seed/supabase/functions/_shared:/home/deno/functions/_shared:ro" \
  --volume "$ODP_DEMO_DENO_CACHE:/root/.cache/deno" \
  "$functions_image" start --main-service /home/deno/functions/main >/dev/null
warm_port="$(docker port "$project-warm" 9000/tcp | sed -n 's/.*://p' | head -1)"
for function_name in odp-bind odp-managed; do
  warmed=false
  for _ in $(seq 90); do
    code="$(node -e "fetch(process.argv[1]).then((r) => console.log(r.status), () => console.log(0))" "http://127.0.0.1:$warm_port/$function_name")"
    if [[ "$code" -ge 100 && "$code" -lt 500 ]]; then warmed=true; break; fi
    sleep 2
  done
  [[ "$warmed" == true ]] || { echo "The function $function_name did not load." >&2; exit 1; }
done
docker rm --force "$project-warm" >/dev/null

"${compose[@]}" up --detach pg plc pds-a pds-b
check_internal() {
  [[ "$(docker network inspect --format '{{.Internal}}' "$1")" == true ]] || {
    echo 'The demo requires an internal network without outbound access.' >&2
    exit 1
  }
}
check_internal "$ODP_DEMO_LAB_NETWORK"
# Runs one compose command for every instance at once.
on_instances() {
  local instance pids=() failed=0
  for instance in "${instances[@]}"; do
    ( instance_compose "$instance" "$@" >/dev/null ) &
    pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
  [[ "$failed" == 0 ]] || { echo "An instance did not start ($*)." >&2; exit 1; }
}
on_instances up --detach --wait --wait-timeout 600 kong
on_instances run --rm --no-deps migrate
for instance in "${instances[@]}"; do check_internal "$(instance_project "$instance")_internal"; done

# The scenario creates both homes and writes each instance's home settings into its env file; the instances' functions
# and apps start from those files, and the scenario goes on once they are up.
"${compose[@]}" run --rm --no-deps --use-aliases --user "$run_user" scenario &
scenario=$!
for _ in $(seq 300); do
  [[ -e "$ODP_DEMO_HANDSHAKE_DIR/homes-ready" ]] && break
  kill -0 "$scenario" 2>/dev/null || break
  sleep 1
done
if [[ -e "$ODP_DEMO_HANDSHAKE_DIR/homes-ready" ]]; then
  on_instances up --detach --wait --wait-timeout 600 --no-deps functions app
  touch "$ODP_DEMO_HANDSHAKE_DIR/instances-ready"
fi
if ! wait "$scenario"; then
  echo 'Two-home demo failed. Check the scenario error above.' >&2
  exit 1
fi
for instance in "${instances[@]}"; do
  for id in $(docker ps --all --quiet --filter "label=com.docker.compose.project=$(instance_project "$instance")"); do
    if docker inspect --format '{{json .NetworkSettings.Ports}}' "$id" | grep -q HostPort; then
      echo 'An instance publishes a port.' >&2
      exit 1
    fi
  done
done
if [[ "$keep" == true ]]; then
  # The scripted lab's homes live and die with the scenario, so the kept demo is three standalone instances, each with
  # its own home, started the way a person starts one.
  teardown_lab || exit 1
  keep_state="$work/keep-state"
  mkdir -m 700 "$keep_state"
  printf 'work=%q\n' "$work" > "$keep_marker"
  keep=kept
  stop_kept() {
    for instance in "${instances[@]}"; do
      XDG_STATE_HOME="$keep_state" bash "$seed/down.sh" --name "$(instance_field "$instance" 0)" >/dev/null 2>&1 || true
    done
    rm -rf -- "$work" "$keep_marker"
  }
  for instance in "${instances[@]}"; do
    XDG_STATE_HOME="$keep_state" bash "$seed/up.sh" --with-home --name "$(instance_field "$instance" 0)" \
      --app-id "$(slug_of "$instance")" --look "$(instance_field "$instance" 2)" || {
      echo "The kept instance \"$(instance_field "$instance" 0)\" did not start." >&2
      stop_kept
      exit 1
    }
    state="$keep_state/cherry-seed/$(slug_of "$instance")"
    echo "  home: https://pds.$(slug_of "$instance").localhost:$(sed -n "s/^CS_HOME_PORT='\(.*\)'$/\1/p" "$state/instance.env")"
    echo "  trust once in the browser: $state/tls/ca.pem"
  done
  echo 'The demo is left running: three apps, each with its own home. Open the app addresses above.'
  echo 'Remove everything with: bash demo/run.sh --stop'
  exit 0
fi
echo 'Every instance ran on networks without outbound access and published no port.'
echo 'Nothing is left running. To open the apps in a browser, run: bash demo/run.sh --keep (remove them with: bash demo/run.sh --stop).'
