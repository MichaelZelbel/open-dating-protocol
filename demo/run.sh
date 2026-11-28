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
# Ports another Cherry Seed instance of this person has claimed; a kept instance never takes one of them.
user_state="${XDG_STATE_HOME:-$HOME/.local/state}"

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

# Removes everything of the lab and of the kept demo by Compose project label: containers with their unnamed volumes,
# then networks and named volumes. A removal that finds its target already gone is not an error; what is still there
# afterwards is what fails, and is printed.
remove_projects() {
  local code=0 name ids
  local -a names=("$project" "$project-home")
  for instance in "${instances[@]}"; do names+=("$project-$(slug_of "$instance")"); done
  docker rm --force "$project-warm" >/dev/null 2>&1 || true
  for name in "${names[@]}"; do
    ids="$(docker ps --all --quiet --filter "label=com.docker.compose.project=$name")"
    [[ -z "$ids" ]] || docker rm --force --volumes $ids >/dev/null || true
  done
  for name in "${names[@]}"; do
    ids="$(docker network ls --quiet --filter "label=com.docker.compose.project=$name")"
    [[ -z "$ids" ]] || docker network rm $ids >/dev/null || true
    ids="$(docker volume ls --quiet --filter "label=com.docker.compose.project=$name")"
    [[ -z "$ids" ]] || docker volume rm $ids >/dev/null || true
    ids="$(docker ps --all --quiet --filter "label=com.docker.compose.project=$name"
      docker network ls --quiet --filter "label=com.docker.compose.project=$name"
      docker volume ls --quiet --filter "label=com.docker.compose.project=$name")"
    [[ -z "$ids" ]] || { echo "Something of $name is left behind." >&2; code=1; }
  done
  return "$code"
}

# The kept demo's identity bridge (demo/kept-bridge.mjs) runs detached; the marker records its process id. Only a process
# that is still that script is stopped, so a reused id is never touched.
stop_bridge() {
  [[ -n "${bridge_pid:-}" ]] || return 0
  if [[ "$(tr '\0' ' ' < "/proc/$bridge_pid/cmdline" 2>/dev/null)" == *kept-bridge.mjs* ]]; then kill "$bridge_pid" 2>/dev/null || true; fi
}

if [[ "$stop" == true ]]; then
  [[ -e "$keep_marker" ]] || { echo 'No kept demo to stop.' >&2; exit 1; }
  # shellcheck disable=SC1090
  source "$keep_marker"
  stop_bridge
  remove_projects || { echo 'The kept demo could not be removed completely; run --stop again.' >&2; exit 1; }
  [[ "$work" == "${TMPDIR:-/tmp}"/odp-two-homes.* ]] && rm -rf -- "$work"
  rm -f -- "$keep_marker"
  exit 0
fi

if [[ "$keep" == true ]]; then
  [[ ! -e "$keep_marker" ]] || { echo 'A kept demo is already running; remove it first with: bash demo/run.sh --stop' >&2; exit 1; }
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
# The kept demo swaps the lab's override for its own (kept-instance.yaml).
instance_files=(--file "$root/instance.override.yaml")
instance_compose() {
  local slug; slug="$(slug_of "$1")"
  export CS_STATE_DIR="$ODP_DEMO_STATE_DIR/cherry-seed/$slug"
  docker compose --progress quiet --project-name "$(instance_project "$1")" --file "$seed/compose.yaml" \
    "${instance_files[@]}" --env-file "$CS_STATE_DIR/instance.env" "${@:2}"
}
export CS_FUNCTIONS_SUPABASE_URL=https://supabase.test:8443
export CS_APP_IMAGE_TAG
# The app image is built from the exported app and the files beside it (deploy/cherry-seed/app-image).
if trees="$(git -C "$repo" rev-parse HEAD:apps/cherry-seed HEAD:deploy/cherry-seed/app-image 2>/dev/null)"; then
  CS_APP_IMAGE_TAG="$(sha1sum <<< "$trees" | cut -c1-12)"
else
  CS_APP_IMAGE_TAG=local
fi

cleanup() {
  local code=$?
  trap - EXIT
  if [[ "$keep" == kept && "$code" == 0 ]]; then exit 0; fi
  remove_projects || code=1
  stop_bridge
  [[ "$keep" == kept ]] && rm -f -- "$keep_marker"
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
kept_home_slug=kept
sans='DNS:supabase.test,DNS:accounts-a.odp.test,DNS:accounts-b.odp.test,DNS:pds-a.odp.test,DNS:pds-b.odp.test'
sans+=",DNS:pds.$kept_home_slug.localhost,DNS:accounts.$kept_home_slug.localhost,DNS:pds.$kept_home_slug.odp.test,DNS:*.pds.$kept_home_slug.odp.test"
# The kept demo stays up for days; the scripted lab lives for one run.
cert_days=1
[[ "$keep" == true ]] && cert_days=30
for instance in "${instances[@]}"; do
  sans+=",DNS:supabase-$(slug_of "$instance").odp.test,DNS:$(slug_of "$instance").odp.test"
done
tls="$ODP_DEMO_TLS_DIR"
openssl req -x509 -newkey rsa:2048 -nodes -subj /CN=odp-demo-lab-ca \
  -days "$cert_days" -keyout "$tls/ca-key.pem" -out "$tls/ca.pem" >/dev/null 2>&1
openssl req -newkey rsa:2048 -nodes -subj /CN=supabase.test -keyout "$tls/key.pem" -out "$tls/server.csr" >/dev/null 2>&1
openssl x509 -req -in "$tls/server.csr" -CA "$tls/ca.pem" -CAkey "$tls/ca-key.pem" -CAcreateserial -days "$cert_days" \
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

# Services come up one wave at a time. `up` creates every container of a wave at once and starts each when what it
# depends on is healthy, so a container waiting for a slow dependency sits created for seconds; anything else that
# prunes stopped containers on this Docker host (another run's cleanup) then removes it from under `--wait`.
"${compose[@]}" up --detach --wait pg
"${compose[@]}" up --detach plc pds-a pds-b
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
# The same waves for an instance: its database, then what needs the database, then the gateway.
start_gateways() {
  on_instances up --detach --wait --wait-timeout 600 db
  on_instances up --detach --wait --wait-timeout 600 auth rest
  on_instances up --detach --wait --wait-timeout 600 storage
  on_instances up --detach --wait --wait-timeout 600 kong
}
start_gateways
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
  # The scripted lab's homes live and die with the scenario, so the kept demo starts its own: one home the three
  # instances share, on a lab network of its own, under names that never collide with a person's own instances.
  remove_projects || exit 1
  rm -rf -- "$ODP_DEMO_STATE_DIR/cherry-seed"
  printf 'work=%q\nproject=%q\n' "$work" "$project" > "$keep_marker"
  keep=kept
  fail_kept() {
    echo "$1" >&2
    if [[ -n "${kept_home+x}" ]]; then "${kept_home[@]}" logs --tail 40 home pds >&2 || true; fi
    stop_bridge
    remove_projects >/dev/null 2>&1 || true
    rm -rf -- "$work" "$keep_marker"
    exit 1
  }
  free_port() {
    node --input-type=module -e "
      import net from 'node:net'
      const taken = new Set(process.argv.slice(2))
      for (let port = Number(process.argv[1]); port < 65536; port += 1) {
        if (taken.has(String(port))) continue
        const free = await new Promise((resolve) => net.createServer().once('error', () => resolve(false)).listen(port, '127.0.0.1', function () { this.close(() => resolve(true)) }))
        if (free) { console.log(port); break }
      }" "$@"
  }
  claimed="$(for file in "$user_state"/cherry-seed/*/instance.env; do
    if [[ -e "$file" ]]; then sed -n "s/^CS_\(APP\|API\|HOME\)_PORT='\(.*\)'$/\2/p" "$file"; fi
  done)"
  claimed=($claimed)
  # Sets $taken; not run in a subshell, so the claim is kept for the next call.
  take_port() { taken="$(free_port "$1" "${claimed[@]}")"; claimed+=("$taken"); }
  take_port 9443
  home_port="$taken"
  state_dirs=()
  for instance in "${instances[@]}"; do
    slug="$(slug_of "$instance")"
    take_port 3000
    app_port="$taken"
    take_port 54321
    state="$(node "$seed/lib.mjs" init --name "${instance%%:*}" --app-id "$slug" --look "$(instance_field "$instance" 2)" \
      --port "$app_port" --api-port "$taken" --home-port "$home_port" --with-home)"
    mkdir "$state/tls"
    cp "$tls/ca.pem" "$tls/cert.pem" "$tls/key.pem" "$state/tls/"
    chmod 644 "$state/tls/key.pem"
    state_dirs+=("$state")
  done
  home_config="$work/keep-home-config"
  mkdir -m 755 "$home_config"
  node "$root/kept-home.mjs" partners "$home_config" "${state_dirs[@]}"
  export KEPT_HOME_SLUG="$kept_home_slug" KEPT_HOME_PORT="$home_port" KEPT_HOME_CONFIG_DIR="$home_config"
  export KEPT_HOME_APP_ID="$(slug_of "${instances[0]}")" KEPT_HOME_APP_NAME="${instances[0]%%:*}"
  export KEPT_SAMPLE_DID_TEMPLATE="did:web:demo-NN.pds.$kept_home_slug.odp.test"
  kept_home=(docker compose --progress quiet --project-name "$project-home" --file "$root/kept-home.yaml")
  # The gateways first: the shared home joins each instance's internal network, which exists once its gateway does.
  instance_files=(--file "$root/kept-instance.yaml")
  start_gateways
  for index in 1 2 3; do
    network="$(instance_project "${instances[index - 1]}")_internal"
    check_internal "$network"
    export "KEPT_INSTANCE_NETWORK_$index=$network"
  done
  echo 'Starting the shared home...'
  "${kept_home[@]}" up --detach --wait pg || fail_kept 'The shared home did not start.'
  "${kept_home[@]}" up --detach --wait --wait-timeout 900 home || fail_kept 'The shared home did not become ready.'
  "${kept_home[@]}" up --detach --wait home-edge || fail_kept 'The shared home is not reachable from a browser.'
  home_state="$("${kept_home[@]}" exec -T home cat /home-data/space.json)"
  space_uri="$(node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).spaceUri' <<< "$home_state")"
  sample_sql="$(node "$root/kept-home.mjs" sample-sql "pds.$kept_home_slug.odp.test" <<< "$home_state")"
  # One sealing key for the three instances, so a member's account can be opened by whichever instance holds a copy.
  managed_key="$(openssl rand -base64 32)"
  for state in "${state_dirs[@]}"; do node "$root/kept-home.mjs" settings "$state" "$kept_home_slug" "$home_port" "$space_uri" "$managed_key"; done

  on_instances run --rm --no-deps migrate
  # Each instance's database accepts the lab's samples (lab-samples.sql) and registers the ten the home loaded.
  for instance in "${instances[@]}"; do
    { cat "$seed/db/lab-samples.sql"; echo "$sample_sql"; } |
      instance_compose "$instance" exec -T db psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 --quiet >/dev/null ||
      fail_kept "The samples could not be registered for \"${instance%%:*}\"."
  done
  on_instances up --detach --wait --wait-timeout 600 --no-deps functions app
  # The instances' members are copied between the instances while the demo runs (lab only).
  bridge_projects=()
  for instance in "${instances[@]}"; do bridge_projects+=("$(instance_project "$instance")"); done
  setsid node "$root/kept-bridge.mjs" "${bridge_projects[@]}" > "$work/bridge.log" 2>&1 < /dev/null &
  bridge_pid=$!
  printf 'bridge_pid=%q\n' "$bridge_pid" >> "$keep_marker"
  NODE_EXTRA_CA_CERTS="$ODP_DEMO_TLS_DIR/ca.pem" node "$root/kept-check.mjs" "$ODP_DEMO_STATE_DIR" "$kept_home_slug" "$home_port" || fail_kept 'The kept demo did not pass its check.'
  for instance in "${instances[@]}"; do
    state="$ODP_DEMO_STATE_DIR/cherry-seed/$(slug_of "$instance")"
    echo "\"${instance%%:*}\": http://localhost:$(sed -n "s/^CS_APP_PORT='\(.*\)'$/\1/p" "$state/instance.env")"
  done
  echo "  the shared home: https://pds.$kept_home_slug.localhost:$home_port"
  echo "  trust once in the browser: $ODP_DEMO_TLS_DIR/ca.pem"
  echo 'The demo is left running: three apps on one shared home. Open the app addresses above.'
  echo 'Remove everything with: bash demo/run.sh --stop'
  exit 0
fi
echo 'Every instance ran on networks without outbound access and published no port.'
echo 'Nothing is left running. To open the apps in a browser, run: bash demo/run.sh --keep (remove them with: bash demo/run.sh --stop).'
