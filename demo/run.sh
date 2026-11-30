#!/usr/bin/env bash
set -Eeuo pipefail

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
if [[ "$keep" == true || "$stop" == true ]] && [[ "${ODP_DEMO_PINNED_PID:-}" != "$BASHPID" ]]; then
  exec python3 "$(dirname -- "${BASH_SOURCE[0]}")/pin-docker.py" "$0" "$@"
fi
unset ODP_DEMO_PINNED_PID

# Ports another Cherry Seed instance of this person has claimed; a kept instance never takes one of them.
user_state="${XDG_STATE_HOME:-$HOME/.local/state}"

for tool in docker openssl node git; do
  command -v "$tool" >/dev/null || { echo "The two-home demo requires $tool." >&2; exit 1; }
done
docker compose version >/dev/null

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd -- "$root/.." && pwd)"
seed="$repo/deploy/cherry-seed"
source "$root/keep-record.sh"

# Name, app id and look of the three Cherry Seed instances; the first two use home A, the third home B.
instances=("Cherry Seed:cherry-seed:cherry-seed" "City Walks:city-walks:harbour" "World Hangouts:world-hangouts:meadow")
instance_field() { local IFS=:; local -a parts=($1); echo "${parts[$2]}"; }
slug_of() { instance_field "$1" 1; }

# Removes everything of the lab and of the kept demo by Compose project label: containers with their unnamed volumes,
# then networks and named volumes. A removal that finds its target already gone is not an error; what is still there
# afterwards is what fails, and is printed.
remove_projects() {
  local code=0 name ids instance kind
  local -a names=("$project" "$project-home")
  check_docker_engine || return 1
  for instance in "${instances[@]}"; do names+=("$project-$(slug_of "$instance")"); done
  for name in "${names[@]}"; do
    if ids="$(resources_to_remove "$name" container ps --all)"; then
      [[ -z "$ids" ]] || docker rm --force --volumes $ids >/dev/null || true
    else
      code=1
    fi
  done
  for name in "${names[@]}"; do
    for kind in network volume; do
      if ids="$(resources_to_remove "$name" "$kind" "$kind" ls)"; then
        [[ -z "$ids" ]] || docker "$kind" rm $ids >/dev/null || true
      else
        code=1
      fi
    done
  done
  for name in "${names[@]}"; do
    for kind in 'ps --all' 'network ls' 'volume ls'; do
      if ! ids="$(project_resources "$name" $kind)"; then
        code=1
      elif [[ -n "$ids" ]]; then
        echo "Something of $name is left behind ($kind)." >&2
        code=1
      fi
    done
  done
  check_docker_engine || code=1
  return "$code"
}

project_resources() {
  local name="$1"
  shift
  docker "$@" --quiet --filter "label=com.docker.compose.project=$name"
}

resources_to_remove() {
  local name="$1" kind="$2"
  shift 2
  if [[ "$legacy_verified" == true ]]; then
    printf '%s' "${legacy_resources[$name:$kind]}"
  else
    project_resources "$name" "$@"
  fi
}

private_directory() {
  local mode
  if (umask 077; mkdir -p -- "$1") &&
    [[ ! -L "$1" && -O "$1" ]] &&
    mode="$(stat -c '%a' -- "$1")" &&
    [[ "$mode" == 700 || "$mode" == 2700 ]]; then
    return 0
  fi
  echo "Expected a private directory owned by this user: $1" >&2
  return 1
}

docker_engine() {
  local identity
  identity="$(docker info --format '{{.ID}}')" && [[ -n "$identity" ]] || return 1
  printf '%s\n' "$identity"
}

check_docker_engine() {
  if [[ "$keep" == true || "$stop" == true ]]; then
    local identity
    if ! identity="$(docker_engine)" || [[ "$identity" != "$engine" ]]; then
      echo 'Use the same Docker daemon that started the kept demo.' >&2
      return 1
    fi
  fi
}

remove_run() {
  remove_projects || return 1
  if [[ "$legacy_verified" == true ]]; then
    [[ "$(stat -c '%d:%i:%z' -- "$keep_record")" == "$legacy_marker_id" && ! -L "$work" ]] || return 1
    if [[ -e "$work" ]]; then
      legacy_scratch_has_identity || return 1
    fi
  fi
  rm -rf -- "$work" || return 1
  if [[ "$keep" == true || "$stop" == true ]]; then rm -f -- "$keep_record" || return 1; fi
  if [[ "$legacy_verified" == true ]]; then rm -f -- "$legacy_journal"; fi
}

# The old file has no Engine ID. The labelled containers' original read-only
# bind mounts link the selected Engine and each occupied project to this scratch tree.
legacy_verified=false
declare -A legacy_resources=()
legacy_proof=()
verify_legacy_projects() {
  local name ids networks volumes source target instance kind id identity entry
  local -a inventory=()
  local -A saved_inventory=()
  local -a names=("$project" "$project-home")
  local confirmed=false
  for instance in "${instances[@]}"; do names+=("$project-$(slug_of "$instance")"); done
  if [[ ${#legacy_proof[@]} == 0 ]]; then
    engine="$(docker_engine)" || return 1
  else
    for entry in "${legacy_proof[@]:4}"; do saved_inventory["$entry"]=true; done
  fi
  check_docker_engine || return 1
  for name in "${names[@]}"; do
    ids="$(project_resources "$name" ps --all --no-trunc)" &&
      networks="$(project_resources "$name" network ls --no-trunc)" &&
      volumes="$(project_resources "$name" volume ls)" || return 1
    legacy_resources[$name:container]="$ids"
    legacy_resources[$name:network]="$networks"
    legacy_resources[$name:volume]="$volumes"
    for kind in container network volume; do
      while IFS= read -r id; do
        [[ -n "$id" ]] || continue
        identity="$id"
        if [[ "$kind" == volume ]]; then
          # Docker lists volumes by name. Include their creation metadata so a
          # replacement under a previously verified name fails the retry.
          identity="$(docker volume inspect --format '{{json .}}' -- "$id" | sha256sum)" || return 1
        fi
        entry="$name:$kind:$id:$identity"
        if [[ ${#legacy_proof[@]} != 0 ]]; then
          [[ "${saved_inventory[$entry]:-}" == true ]] || return 1
        else
          inventory+=("$entry")
        fi
      done <<< "${legacy_resources[$name:$kind]}"
    done
    [[ ${#legacy_proof[@]} == 0 && -n "$ids$networks$volumes" ]] || continue
    [[ -n "$ids" && "$name" != "$project" ]] || return 1
    if [[ "$name" == "$project-home" ]]; then
      source="$work/keep-home-config"
      target=/config
    else
      source="$work/state/cherry-seed/${name#"$project-"}/tls"
      target=/home/kong/tls
    fi
    docker container inspect --format '{{json .Mounts}}' $ids |
      node --input-type=module -e '
        import { readFileSync, realpathSync, statSync } from "node:fs";
        const [source, target] = process.argv.slice(1);
        const mounts = readFileSync(0, "utf8").trim().split("\n").flatMap(line => JSON.parse(line) ?? []);
        const expectedPath = realpathSync(source);
        const expected = statSync(source, { bigint: true });
        const matches = mounts.some(m => {
          if (m.Type !== "bind" || m.Destination !== target || m.RW !== false ||
              !m.Source?.startsWith("/")) return false;
          try {
            if (realpathSync(m.Source) !== expectedPath) return false;
            const actual = statSync(m.Source, { bigint: true });
            return actual.dev === expected.dev && actual.ino === expected.ino;
          } catch {
            return false;
          }
        });
        if (!matches) process.exit(1);
      ' "$source" "$target" || return 1
    confirmed=true
  done
  check_docker_engine || return 1
  if [[ ${#legacy_proof[@]} == 0 ]]; then
    [[ "$confirmed" == true ]] && legacy_scratch_has_identity &&
      save_legacy_proof "${inventory[@]}"
  fi
}

if [[ "$keep" == true || "$stop" == true ]]; then
  for tool in flock realpath stat; do
    command -v "$tool" >/dev/null || { echo "Keeping or stopping the demo requires $tool." >&2; exit 1; }
  done
  canonical_path user_state -m -- "$user_state"
  keep_dir="$user_state/odp-demo"
  legacy_scratch="${TMPDIR:-/tmp}"
  legacy_marker="$legacy_scratch/odp-demo-keep-$(id -u).env"
  if [[ "$stop" == true && -d "$user_state" && -x "$user_state" &&
        ! -w "$user_state" && ! -e "$keep_dir" && ! -L "$keep_dir" &&
        ( -e "$legacy_marker" || -L "$legacy_marker" ) ]]; then
    # Legacy installs used TMPDIR only. Their marker supplies the lock.
    :
  else
    private_directory "$keep_dir"
    # Lock the directory inode, which remains in place across starts and stops.
    exec {state_lock}<"$keep_dir"
    flock --exclusive --wait 1800 "$state_lock"
  fi
  keep_record="$keep_dir/run"
  if [[ "$stop" == true ]]; then
    if read_keep_record "$keep_record" "$user_state"; then
      :
    elif [[ "$?" == 2 ]]; then
      if [[ ! -e "$legacy_marker" && ! -L "$legacy_marker" ]]; then
        echo 'No kept demo to stop.' >&2
        exit 1
      fi
      if ! read_legacy_keep_record "$legacy_marker" "$legacy_scratch" || ! verify_legacy_projects; then
        echo 'Could not verify the legacy kept demo on this Docker daemon. Its recovery files were left in place.' >&2
        exit 1
      fi
      keep_record="$legacy_marker_path"
      legacy_verified=true
    else
      echo "Invalid kept demo record: $keep_record" >&2
      exit 1
    fi
  else
    printf -v stop_command 'XDG_STATE_HOME=%q bash demo/run.sh --stop' "$user_state"
    [[ ! -e "$keep_record" && ! -L "$keep_record" ]] || {
      printf 'A kept demo is already running or needs cleanup. Run: %s\n' "$stop_command" >&2
      exit 1
    }
    if [[ -e "$legacy_marker" || -L "$legacy_marker" ]]; then
      echo 'A legacy kept demo is already running or needs cleanup. Run bash demo/run.sh --stop with its original TMPDIR and Docker daemon.' >&2
      exit 1
    fi
  fi
  if [[ "$stop" == true ]]; then
    remove_run || { echo 'The kept demo could not be removed completely; run --stop again.' >&2; exit 1; }
    exit 0
  fi
fi

cleanup() {
  local code=$? pid
  trap - EXIT
  trap '' INT TERM
  if [[ -n "$scenario" && ! -e "$ODP_DEMO_HANDSHAKE_DIR/instances-ready" ]]; then
    if ! printf 'cancelled\n' > "$ODP_DEMO_HANDSHAKE_DIR/instances-aborted"; then
      echo 'Could not write the scenario cancellation marker. Stopping the scenario.' >&2
      if check_docker_engine; then
        # Compose may still be creating the container when cancellation arrives.
        while kill -0 "$scenario" 2>/dev/null; do
          if docker kill "$project-scenario" >/dev/null 2>&1; then break; fi
          sleep 1
        done
      fi
    fi
  fi
  for pid in "${instance_pids[@]}"; do wait "$pid" || true; done
  if [[ -n "$scenario" ]]; then wait "$scenario" || true; fi
  if [[ "$code" == 0 && "$kept_ready" == true ]]; then exit 0; fi
  if [[ "$provisioning" == true ]]; then
    if [[ "$cleanup_failed" == false ]]; then remove_run || code=1; fi
  else
    if [[ "$work_acquired" == true ]]; then rm -rf -- "$work" || code=1; fi
    if [[ -n "$scratch_record" ]]; then
      if [[ -e "$scratch_record" ]]; then
        rm -f -- "$scratch_record" || code=1
      elif [[ ! -e "$work" ]]; then
        rm -f -- "$keep_record" || code=1
      fi
    fi
  fi
  exit "$code"
}
instance_pids=()
scenario=
kept_ready=false cleanup_failed=false provisioning=false work_acquired=false scratch_record=
trap cleanup EXIT
# Defer signals while an acquisition can succeed before Bash records its ownership.
pending_signal=0
trap 'pending_signal=130' INT
trap 'pending_signal=143' TERM
project="odp-two-homes-$(openssl rand -hex 6)"
if [[ "$keep" == true ]]; then
  engine="$(docker_engine)" || { echo 'Could not identify the Docker daemon.' >&2; exit 1; }
  canonical_path scratch -- "${TMPDIR:-/tmp}"
  work="${scratch%/}/odp-two-homes.${project##*-}"
  (( pending_signal == 0 )) || exit "$pending_signal"
  scratch_record="$keep_dir/run.${project##*-}"
  (trap '' INT TERM; umask 077; mkdir -- "$work")
  work_acquired=true
  (( pending_signal == 0 )) || exit "$pending_signal"
  (umask 077; write_keep_record "$scratch_record" "$user_state" "$project" "$work" "$engine")
  mv -f -- "$scratch_record" "$keep_record"
else
  work="$(trap '' INT TERM; mktemp -d "${TMPDIR:-/tmp}/odp-two-homes.XXXXXXXX")"
  work_acquired=true
fi
trap 'exit 130' INT
trap 'exit 143' TERM
(( pending_signal == 0 )) || exit "$pending_signal"
provisioning=true

run_user="$(id -u):$(id -g)"
# Rootless Docker maps the host user to root inside the container, so the host ids would be a stranger
# there and could not read the root-only key the script just made; root in the container is the same user.
docker_security="$(docker info --format '{{join .SecurityOptions " "}}' 2>/dev/null || true)"
if [[ "$docker_security" == *rootless* ]]; then run_user=0:0; fi

export ODP_DEMO_TLS_DIR="$work/tls" ODP_DEMO_STATE_DIR="$work/state" ODP_DEMO_HANDSHAKE_DIR="$work/handshake"
mkdir -m 755 "$ODP_DEMO_TLS_DIR" "$ODP_DEMO_HANDSHAKE_DIR"
mkdir -m 700 "$ODP_DEMO_STATE_DIR"
chmod 755 "$work"
# A cache of the functions' Deno modules, not state: it is filled before the lab network exists, so nothing is
# downloaded while the demo runs.
export ODP_DEMO_DENO_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/odp-demo/deno"
mkdir -p "$ODP_DEMO_DENO_CACHE"

export ODP_DEMO_LAB_NETWORK="${project}_default"
compose=(docker compose --progress quiet --project-name "$project" --file "$root/compose.yaml")

instance_project() { echo "$project-$(slug_of "$1")"; }
export XDG_STATE_HOME="$ODP_DEMO_STATE_DIR"
# The kept demo swaps the lab's override for its own (kept-instance.yaml).
instance_files=(--file "$root/instance.override.yaml")
instance_compose() (
  local slug state key keys
  slug="$(slug_of "$1")"
  state="$ODP_DEMO_STATE_DIR/cherry-seed/$slug"
  keys="$(node "$seed/lib.mjs" setting-keys "$state")" || return 1
  # Compose gives exported values precedence over the generated instance env file.
  for key in $keys; do unset "$key"; done
  # Home settings may not be present in the file until the scenario has created the homes.
  while IFS= read -r key; do
    case "$key" in
      CS_APP_IMAGE_TAG|CS_FUNCTIONS_SUPABASE_URL) ;;
      CS_*) unset "$key" ;;
    esac
  done < <(compgen -e)
  CS_STATE_DIR="$state" docker compose --progress quiet --project-name "$(instance_project "$1")" --file "$seed/compose.yaml" \
    "${instance_files[@]}" --env-file "$state/instance.env" "${@:2}"
)
export CS_FUNCTIONS_SUPABASE_URL=https://supabase.test:8443
export CS_APP_IMAGE_TAG
# The app image is built from the exported app and the files beside it (deploy/cherry-seed/app-image).
if trees="$(git -C "$repo" rev-parse HEAD:apps/cherry-seed HEAD:deploy/cherry-seed/app-image 2>/dev/null)"; then
  CS_APP_IMAGE_TAG="$(sha1sum <<< "$trees" | cut -c1-12)"
else
  CS_APP_IMAGE_TAG=local
fi

export ODP_DEMO_PG_PASSWORD="$(openssl rand -hex 24)"
export ODP_DEMO_JWT_A="$(openssl rand -hex 32)" ODP_DEMO_JWT_B="$(openssl rand -hex 32)"
export ODP_DEMO_ADMIN_A="$(openssl rand -hex 32)" ODP_DEMO_ADMIN_B="$(openssl rand -hex 32)"
export ODP_DEMO_PLC_A="$(openssl rand -hex 32)" ODP_DEMO_PLC_B="$(openssl rand -hex 32)"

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
# RootlessKit can reject a port allocated by the daemon if the host already uses it.
# Remove the failed container before asking Docker for another dynamic loopback port.
warm_bind_error='^docker: Error response from daemon: .*RootlessKit PortManager\.AddPort\(\): listen tcp4 127\.0\.0\.1:[0-9]+: bind: address already in use$'
for warm_attempt in 1 2 3; do
  if warm_error="$(docker run --detach --name "$project-warm" --label "com.docker.compose.project=$project" --publish 127.0.0.1::9000 \
      --env VERIFY_JWT=false --env SUPABASE_URL=http://warm.invalid --env SUPABASE_ANON_KEY=x --env SUPABASE_SERVICE_ROLE_KEY=x \
      --volume "$seed/functions-main:/home/deno/functions/main:ro" \
      --volume "$repo/apps/cherry-seed/supabase/functions/odp-bind:/home/deno/functions/odp-bind:ro" \
      --volume "$repo/apps/cherry-seed/supabase/functions/odp-managed:/home/deno/functions/odp-managed:ro" \
      --volume "$repo/apps/cherry-seed/supabase/functions/_shared:/home/deno/functions/_shared:ro" \
      --volume "$ODP_DEMO_DENO_CACHE:/root/.cache/deno" \
      "$functions_image" start --main-service /home/deno/functions/main 2>&1 >/dev/null)"; then
    break
  else
    warm_status=$?
  fi
  printf '%s\n' "$warm_error" >&2
  # Some Docker clients append a usage hint after the daemon error.
  [[ "${warm_error%%$'\n'*}" =~ $warm_bind_error ]] || exit "$warm_status"
  if [[ "$warm_attempt" == 3 ]]; then
    echo 'Could not publish the function-cache warm-up port after three attempts.' >&2
    exit 1
  fi
  check_docker_engine
  docker rm --force --volumes "$project-warm" >/dev/null
  echo 'Retrying the function-cache warm-up on another loopback port.' >&2
done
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
docker rm --force --volumes "$project-warm" >/dev/null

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
# Compose quiet mode emits the daemon error without progress messages.
record_bind_conflict() {
  local port="$1" diagnostic="$2"
  local address="127\\.0\\.0\\.1:$port"
  local conflict="Bind for $address failed: port is already allocated"
  local rootless="RootlessKit PortManager\\.AddPort\\(\\): listen tcp4 $address: bind: address already in use"
  local host_bind="failed to bind host port $address/tcp: (.*bind: )?address already in use"
  local daemon_error="^Error response from daemon: .*($conflict|$rootless|$host_bind)[[:space:]]*$"
  [[ -n "$port" && "$diagnostic" != *$'\n'* && "$diagnostic" =~ $daemon_error ]] || return 1
  rejected_ports+=("$port")
}

# Join the whole wave before classifying failures or removing any project.
on_instances() {
  local publication="$1" instance slug index pid diagnostic port
  shift
  local -a statuses=()
  local failed=0 unrelated=0
  for instance in "${instances[@]}"; do
    slug="$(slug_of "$instance")"
    instance_compose "$instance" "$@" >/dev/null 2>"$work/$slug.stderr" &
    instance_pids+=($!)
  done
  for pid in "${instance_pids[@]}"; do
    if wait "$pid"; then statuses+=(0); else statuses+=("$?"); fi
  done
  instance_pids=()
  for index in "${!statuses[@]}"; do
    slug="$(slug_of "${instances[index]}")"
    if [[ "${statuses[index]}" == 0 ]]; then
      cat "$work/$slug.stderr" >&2
      continue
    fi
    diagnostic="$(<"$work/$slug.stderr")"
    printf '%s\n' "$diagnostic" >&2
    failed=1
    port=
    case "$publication" in
      kong) port="${api_ports[$slug]}" ;;
      app) port="${app_ports[$slug]}" ;;
    esac
    record_bind_conflict "$port" "$diagnostic" || unrelated=1
  done
  if (( failed )); then
    echo "An instance did not start ($*)." >&2
    if (( unrelated )); then return 1; fi
    return 2
  fi
}
# The same waves for an instance: its database, then what needs the database, then the gateway.
start_gateways() {
  on_instances '' up --detach --wait --wait-timeout 600 db &&
    on_instances '' up --detach --wait --wait-timeout 600 auth rest &&
    on_instances '' up --detach --wait --wait-timeout 600 storage &&
    on_instances "$1" up --detach --wait --wait-timeout 600 kong
}
start_gateways ''
on_instances '' run --rm --no-deps migrate
for instance in "${instances[@]}"; do check_internal "$(instance_project "$instance")_internal"; done

# The scenario creates both homes and writes each instance's home settings into its env file; the instances' functions
# and apps start from those files, and the scenario goes on once they are up.
trap 'pending_signal=130' INT
trap 'pending_signal=143' TERM
"${compose[@]}" run --rm --no-deps --use-aliases --name "$project-scenario" --user "$run_user" scenario &
scenario=$!
trap 'exit 130' INT
trap 'exit 143' TERM
(( pending_signal == 0 )) || exit "$pending_signal"
for _ in $(seq 300); do
  [[ -e "$ODP_DEMO_HANDSHAKE_DIR/homes-ready" ]] && break
  kill -0 "$scenario" 2>/dev/null || break
  sleep 1
done
if [[ -e "$ODP_DEMO_HANDSHAKE_DIR/homes-ready" ]]; then
  on_instances '' up --detach --wait --wait-timeout 600 --no-deps functions app
  touch "$ODP_DEMO_HANDSHAKE_DIR/instances-ready"
fi
if ! wait "$scenario"; then
  scenario=
  echo 'Two-home demo failed. Check the scenario error above.' >&2
  exit 1
fi
scenario=
for instance in "${instances[@]}"; do
  for id in $(docker ps --all --quiet --filter "label=com.docker.compose.project=$(instance_project "$instance")"); do
    if docker inspect --format '{{json .NetworkSettings.Ports}}' "$id" | grep -q HostPort; then
      echo 'An instance publishes a port.' >&2
      exit 1
    fi
  done
done
free_port() {
  node --input-type=module -e "
    import net from 'node:net'
    const taken = new Set(process.argv.slice(2))
    for (let port = Number(process.argv[1]); port < 65536; port += 1) {
      if (taken.has(String(port))) continue
      const free = await new Promise((resolve) => net.createServer().once('error', () => resolve(false)).listen(port, '127.0.0.1', function () { this.close(() => resolve(true)) }))
      if (free) { console.log(port); process.exit(0) }
    }
    console.error('No free loopback port in range ' + process.argv[1] + '–65535.')
    process.exitCode = 1
  " "$@"
}

# Sets $taken in this shell so the next selection sees the claim.
take_port() {
  taken="$(free_port "$1" "${claimed[@]}")" || return 1
  claimed+=("$taken")
}

standalone_ports() (
  unset CS_APP_PORT CS_API_PORT CS_HOME_PORT CS_WITH_HOME
  local selection model
  local -a compose=(docker compose --project-name odp-port-claims --env-file "$1")
  local -a profiles=()
  # Use Compose to parse the saved home flag, then read actual publications
  # from the standalone model, including Compose defaults and active profiles.
  if ! selection="$("${compose[@]}" --file - config --format json 2>/dev/null <<'YAML'
services:
  claims:
    image: scratch
    environment:
      CS_WITH_HOME: ${CS_WITH_HOME:-false}
YAML
)" ||
    ! selection="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(0)).services.claims.environment.CS_WITH_HOME)' <<< "$selection" 2>/dev/null)"; then
    echo 'Could not parse standalone Cherry Seed settings.' >&2
    return 1
  fi
  if [[ "$selection" == true ]]; then profiles=(--profile home); fi
  if ! model="$(CS_STATE_DIR="${1%/*}" "${compose[@]}" "${profiles[@]}" --file "$seed/compose.yaml" config --format json 2>/dev/null)"; then
    echo 'Could not render standalone Cherry Seed publications. Check the saved instance settings.' >&2
    return 1
  fi
  if ! node -e '
    const { services } = JSON.parse(require("fs").readFileSync(0))
    const ports = Object.values(services).flatMap(service => service.ports ?? [])
    if (ports.some(({ published }) => !/^[0-9]+$/.test(published))) process.exit(1)
    console.log(ports.map(({ published }) => published).join("\n"))
  ' <<< "$model" 2>/dev/null; then
    echo 'Expected fixed standalone Cherry Seed publications.' >&2
    return 1
  fi
)

configure_kept() {
  local instance slug state file ports port
  claimed=("${rejected_ports[@]}")
  for file in "$user_state"/cherry-seed/*/instance.env; do
    [[ -e "$file" ]] || continue
    ports="$(standalone_ports "$file")" || return 1
    while IFS= read -r port; do claimed+=("$port"); done <<< "$ports"
  done
  take_port 9443 || return 1
  home_port="$taken"
  state_dirs=()
  for instance in "${instances[@]}"; do
    slug="$(slug_of "$instance")"
    take_port 3000 || return 1
    app_ports[$slug]="$taken"
    take_port 54321 || return 1
    api_ports[$slug]="$taken"
    state="$(node "$seed/lib.mjs" init --name "${instance%%:*}" --app-id "$slug" --look "$(instance_field "$instance" 2)" \
      --port "${app_ports[$slug]}" --api-port "$taken" --home-port "$home_port" --with-home)" || return 1
    mkdir "$state/tls" &&
      cp "$tls/ca.pem" "$tls/cert.pem" "$tls/key.pem" "$state/tls/" &&
      chmod 644 "$state/tls/key.pem" || return 1
    state_dirs+=("$state")
  done
  mkdir -m 755 "$home_config" &&
    node "$root/kept-home.mjs" partners "$home_config" "${state_dirs[@]}" || return 1
  export KEPT_HOME_PORT="$home_port"
}

kept_home_logs() {
  "${kept_home[@]}" logs --tail 40 home pds plc pg-tcp-ready >&2 || true
}

start_kept_home() {
  local diagnostic
  echo 'Starting the shared home...'
  if ! "${kept_home[@]}" up --detach --wait --wait-timeout 900 home; then
    echo 'The shared home did not become ready.' >&2
    kept_home_logs
    return 1
  fi
  if diagnostic="$("${kept_home[@]}" up --detach --wait home-edge 2>&1)"; then
    [[ -z "$diagnostic" ]] || printf '%s\n' "$diagnostic" >&2
  else
    printf '%s\n' "$diagnostic" >&2
    echo 'The shared home is not reachable from a browser.' >&2
    if record_bind_conflict "$home_port" "$diagnostic"; then return 2; fi
    kept_home_logs
    return 1
  fi
}

provision_kept() {
  local index network home_state space_uri sample_sql state instance
  configure_kept || return 1
  # The shared home joins the internal networks created by the gateway waves.
  start_gateways kong || return "$?"
  for index in "${!instances[@]}"; do
    network="$(instance_project "${instances[index]}")_internal"
    check_internal "$network"
    export "KEPT_INSTANCE_NETWORK_$((index + 1))=$network"
  done
  start_kept_home || return "$?"
  home_state="$("${kept_home[@]}" exec -T home cat /home-data/space.json)" || return 1
  space_uri="$(node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).spaceUri' <<< "$home_state")" || return 1
  sample_sql="$(node "$root/kept-home.mjs" sample-sql "pds.$kept_home_slug.odp.test" <<< "$home_state")" || return 1
  for state in "${state_dirs[@]}"; do
    node "$root/kept-home.mjs" settings "$state" "$kept_home_slug" "$home_port" "$space_uri" || return 1
  done

  on_instances '' run --rm --no-deps migrate || return 1
  # Each instance accepts the lab's sample DIDs and registers the ten the home loaded.
  for instance in "${instances[@]}"; do
    { cat "$seed/db/lab-samples.sql" && echo "$sample_sql"; } |
      instance_compose "$instance" exec -T db psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 --quiet >/dev/null || {
        echo "The samples could not be registered for \"${instance%%:*}\"." >&2
        kept_home_logs
        return 1
      }
  done
  on_instances app up --detach --wait --wait-timeout 600 --no-deps functions app
}

if [[ "$keep" == true ]]; then
  # The lab uses no fixed host publications. Serialize only the kept transition through its final bind.
  remove_projects || { cleanup_failed=true; exit 1; }
  publication_dir="/tmp/odp-demo-ports-$(id -u)"
  private_directory "$publication_dir"
  exec {publication_lock}<"$publication_dir"
  flock --exclusive --wait 1800 "$publication_lock"

  declare -A app_ports api_ports
  rejected_ports=()
  home_config="$work/keep-home-config"
  export KEPT_HOME_SLUG="$kept_home_slug" KEPT_HOME_CONFIG_DIR="$home_config"
  export KEPT_HOME_APP_ID="$(slug_of "${instances[0]}")" KEPT_HOME_APP_NAME="${instances[0]%%:*}"
  export KEPT_SAMPLE_DID_TEMPLATE="did:web:demo-NN.pds.$kept_home_slug.odp.test"
  kept_home=(docker compose --progress quiet --project-name "$project-home" --file "$root/kept-home.yaml")
  instance_files=(--file "$root/kept-instance.yaml")
  for attempt in 1 2 3; do
    rm -rf -- "$ODP_DEMO_STATE_DIR/cherry-seed" "$home_config"
    if provision_kept; then break; else result=$?; fi
    [[ "$result" == 2 ]] || exit 1
    if [[ "$attempt" == 3 ]]; then
      echo 'A selected loopback port was taken on the final startup attempt.' >&2
      exit 1
    fi
    remove_projects || { cleanup_failed=true; exit 1; }
    echo 'A selected loopback port was taken during startup. Retrying the kept demo.' >&2
  done
  exec {publication_lock}<&-
  NODE_EXTRA_CA_CERTS="$ODP_DEMO_TLS_DIR/ca.pem" node "$root/kept-check.mjs" "$ODP_DEMO_STATE_DIR" "$kept_home_slug" "$home_port" || {
    echo 'The kept demo did not pass its check.' >&2
    kept_home_logs
    exit 1
  }
  for instance in "${instances[@]}"; do
    state="$ODP_DEMO_STATE_DIR/cherry-seed/$(slug_of "$instance")"
    address="$(node "$seed/lib.mjs" endpoints "$state" app-url)"
    printf '"%s": %s\n' "${instance%%:*}" "$address"
  done
  echo "  the shared home: https://pds.$kept_home_slug.localhost:$home_port"
  echo "  trust once in the browser: $ODP_DEMO_TLS_DIR/ca.pem"
  echo 'The demo is left running: three apps on one shared home. Open the app addresses above.'
  printf 'Remove everything using the same Docker daemon with: %s\n' "$stop_command"
  kept_ready=true
  exit 0
fi
echo 'Every instance ran on networks without outbound access and published no port.'
echo 'Nothing is left running. To open the apps in a browser, run: bash demo/run.sh --keep (remove them with: bash demo/run.sh --stop).'
