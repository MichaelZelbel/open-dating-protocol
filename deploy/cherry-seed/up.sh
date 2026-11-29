#!/usr/bin/env bash
set -Eeuo pipefail

usage() {
  cat <<'USAGE'
Usage: bash deploy/cherry-seed/up.sh [--with-home] [--name NAME] [--port PORT] [--api-port PORT] [--app-id ID]
         [--look ID] [--no-email-confirm]

Starts one Cherry Seed instance in Docker: a trimmed Supabase (db, auth, rest, kong, functions,
storage), the migrations, and the app. Only two ports are published, both on 127.0.0.1 (loopback):
the app (--port, default the first free one from 3000) and the API (--api-port, from 54321); with
--with-home a third, 127.0.0.1:9443 or the next free port, lets a browser reach the home.
Nothing else is reachable from outside and no secret is printed. Ready means the app answers.

  --name NAME     the instance and the app's displayed name (default "Cherry Seed"); a second
                  instance needs another name, and usually its own --port and --api-port
  --app-id ID     the id the app has at its home (default: NAME as a lowercase slug)
  --look ID       the app's look preset: cherry-seed (default), harbour or meadow
  --no-email-confirm
                  sign-ups are confirmed at once. This is already the only mode: no mail server is reachable
                  from the instance, so the flag only says so out loud
  --with-home     also start a local Open Dating home on the same private network (a PDS, a PLC directory,
                  the authority service and three fictional example profiles); the app keeps its members'
                  profiles there, never in its own database. Without it the app has no home.

Settings are fixed when the instance is first made; to change one, remove the instance (down.sh) and start it again.
State (secrets, certificate) is kept in ${XDG_STATE_HOME:-~/.local/state}/cherry-seed/<slug>/ until
down.sh removes it. Stop and remove one instance with: bash deploy/cherry-seed/down.sh --name NAME
USAGE
}

name='Cherry Seed' port='' api_port='' app_id='' with_home=false look='' no_confirm=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --name) name="${2:?--name needs a value}"; shift 2 ;;
    --port) port="${2:?--port needs a value}"; shift 2 ;;
    --api-port) api_port="${2:?--api-port needs a value}"; shift 2 ;;
    --app-id) app_id="${2:?--app-id needs a value}"; shift 2 ;;
    --look) look="${2:?--look needs a value}"; shift 2 ;;
    --no-email-confirm) no_confirm=true; shift ;;
    --with-home) with_home=true; shift ;;
    *) usage >&2; exit 2 ;;
  esac
done

for tool in docker openssl node; do
  command -v "$tool" >/dev/null || { echo "Cherry Seed requires $tool." >&2; exit 1; }
done
docker compose version >/dev/null
[[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ]] || { echo 'Cherry Seed requires Node 22 or newer.' >&2; exit 1; }

here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd -- "$here/../.." && pwd)"
lib=(node "$here/lib.mjs")
slug="$(node --input-type=module -e "import { slugOf } from '$here/lib.mjs'; console.log(slugOf(process.argv[1]))" "$name")"
source "$here/standalone-compose.sh"

# The first port from $1 that nothing listens on, and that no other Cherry Seed instance has chosen.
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
claimed_ports() {
  local file
  for file in "${XDG_STATE_HOME:-$HOME/.local/state}"/cherry-seed/*/instance.env; do
    [[ -e "$file" ]] || continue
    standalone_settings "$here" "$file" CS_APP_PORT CS_API_PORT CS_HOME_PORT
  done
}

state_dir="$("${lib[@]}" init --name "$name" \
  --port "${port:-$(free_port 3000 $(claimed_ports))}" \
  --api-port "${api_port:-$(free_port 54321 $(claimed_ports))}" \
  $([[ "$with_home" == true ]] && echo --home-port "$(free_port 9443 $(claimed_ports))") \
  ${app_id:+--app-id "$app_id"} ${look:+--look "$look"} \
  $([[ "$no_confirm" == true ]] && echo --no-email-confirm) \
  $([[ "$with_home" == true ]] && echo --with-home))"
env_file="$state_dir/instance.env"

export CS_STATE_DIR="$state_dir"
export CS_APP_IMAGE_TAG
# The app image is built from the exported app and the files beside it (deploy/cherry-seed/app-image).
if trees="$(git -C "$repo" rev-parse HEAD:apps/cherry-seed HEAD:deploy/cherry-seed/app-image 2>/dev/null)"; then
  CS_APP_IMAGE_TAG="$(sha1sum <<< "$trees" | cut -c1-12)"
else
  CS_APP_IMAGE_TAG=local
fi
standalone_compose "$here" "$env_file"
if [[ "$with_home" == true && "$saved_home" != true ]]; then
  echo "Instance \"$name\" was made without a home; remove it with down.sh first." >&2
  exit 1
fi
if [[ "$saved_home" == true ]]; then
  export CS_CHECK_DIAGNOSTICS=true
  # The lab names only exist on the internal network; the gateway answers https there on 8443.
  export CS_FUNCTIONS_SUPABASE_URL=https://supabase.test:8443
else
  export CS_CHECK_DIAGNOSTICS=false
fi

if [[ -n "$("${compose[@]}" ps --quiet 2>/dev/null)" ]]; then
  echo "Instance \"$name\" is already running. Stop it with: bash deploy/cherry-seed/down.sh --name \"$name\"" >&2
  exit 1
fi

if ! model="$("${compose[@]}" config --format json 2>/dev/null)" ||
  ! endpoints="$(node -e '
    const { services } = JSON.parse(require("fs").readFileSync(0))
    const app = services.app.ports[0].published
    const api = services.kong.ports[0].published
    const home = services["home-edge"]?.ports[0].published ?? ""
    for (const port of [app, api, ...(home === "" ? [] : [home])]) {
      if (!/^[0-9]+$/.test(port) || Number(port) < 1 || Number(port) > 65535) process.exit(1)
    }
    function atPort(value, port) {
      const url = new URL(value)
      url.port = port
      return url.origin
    }
    console.log([app, api, home,
      atPort(services.auth.environment.GOTRUE_SITE_URL, app),
      atPort(services.app.environment.APP_SUPABASE_URL, api)].join("\n"))
  ' <<< "$model" 2>/dev/null)"; then
  echo 'Could not determine standalone Cherry Seed endpoints. Check the instance settings.' >&2
  exit 1
fi
unset model
mapfile -t endpoints <<< "$endpoints"
app_port="${endpoints[0]}" api_port="${endpoints[1]}" home_port="${endpoints[2]}"
export CS_APP_URL="${endpoints[3]}" CS_API_URL="${endpoints[4]}"
for published in "$api_port" "$app_port" ${home_port:+"$home_port"}; do
  if [[ "$(free_port "$published")" != "$published" ]]; then
    echo "Port $published is taken; choose another with --port or --api-port." >&2
    exit 1
  fi
done

anon_key="$(standalone_settings "$here" "$env_file" ANON_KEY)"
if [[ ! -s "$state_dir/tls/cert.pem" ]]; then
  mkdir -p "$state_dir/tls"
  sans="DNS:supabase.test,DNS:accounts.$slug.odp.test,DNS:pds.$slug.odp.test,DNS:accounts.$slug.localhost,DNS:pds.$slug.localhost,DNS:$(standalone_settings "$here" "$env_file" CS_APP_ID).odp.test"
  # The functions' TLS client refuses a certificate that is both CA and server, so a one-use CA signs the
  # server certificate; ca.pem is what the containers trust, and the CA key is deleted at once.
  tls="$state_dir/tls"
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=cherry-seed-lab-ca \
    -keyout "$tls/ca-key.pem" -out "$tls/ca.pem" >/dev/null 2>&1
  openssl req -newkey rsa:2048 -nodes -subj /CN=supabase.test -keyout "$tls/key.pem" -out "$tls/server.csr" >/dev/null 2>&1
  openssl x509 -req -in "$tls/server.csr" -CA "$tls/ca.pem" -CAkey "$tls/ca-key.pem" -CAcreateserial -days 30 \
    -extfile <(printf 'subjectAltName=%s\nbasicConstraints=CA:FALSE\n' "$sans") -out "$tls/cert.pem" >/dev/null 2>&1
  rm -- "$tls/ca-key.pem" "$tls/server.csr" "$tls/ca.srl"
  # The directory is 0700 and holds this lab certificate's key; the gateway runs as another user in its container.
  chmod 644 "$tls/ca.pem" "$tls/cert.pem" "$tls/key.pem"
fi

fail_closed() {
  echo "$1 Stopping the instance." >&2
  "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
  exit 1
}

echo "Building images for \"$name\"..."
if [[ "$saved_home" == true ]] && ! docker image inspect odp-plc-lab:29f1a70 >/dev/null 2>&1; then
  docker build --quiet --tag odp-plc-lab:29f1a70 --file packages/server/Dockerfile \
    'https://github.com/did-method-plc/did-method-plc.git#29f1a70ee9f6f80a25946cac103b2f745e371334' >/dev/null
fi
if [[ "$saved_home" == true ]]; then
  bash "$repo/deploy/pds-patched/build.sh" >/dev/null
fi
"${compose[@]}" build >/dev/null
"${compose[@]}" up --no-start >/dev/null
[[ "$(docker network inspect --format '{{.Internal}}' "${project}_internal")" == true ]] ||
  fail_closed 'The internal network is not isolated from the outside.'

if [[ "$saved_home" == true ]]; then
  # The functions need the home's admission Space, which exists once the home has started.
  echo 'Starting the home...'
  "${compose[@]}" up --detach --wait --wait-timeout 600 home >/dev/null ||
    fail_closed 'The home did not become ready.'
  space_uri="$("${compose[@]}" exec -T home cat /home-data/space.json | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).spaceUri')"
  "${lib[@]}" home-settings "$state_dir" "$space_uri" "$home_port"
  # home-settings changed what the functions are configured with; recreate them now, not during the final wait.
  "${compose[@]}" up --no-start >/dev/null
fi

echo "Starting \"$name\"..."
"${compose[@]}" up --detach --wait --wait-timeout 600 >/dev/null ||
  fail_closed 'The instance did not become ready.'

# The functions download their modules on first use, which needs the `warm` network; once each has loaded
# they run from the cache and the container is left on the internal network alone.
echo 'Loading the functions...'
for function_name in odp-bind odp-managed; do
  ANON_KEY="$anon_key" node --input-type=module -e "
    const url = 'http://127.0.0.1:' + process.argv[1] + '/functions/v1/' + process.argv[2]
    for (let attempt = 0; attempt < 90; attempt += 1) {
      const response = await fetch(url, { headers: { apikey: process.env.ANON_KEY } }).catch(() => null)
      if (response && response.status < 500) process.exit(0)
      await new Promise((resolve) => setTimeout(resolve, 2000))
    }
    process.exit(1)" "$api_port" "$function_name" || fail_closed "The function $function_name did not load."
done
docker network disconnect "${project}_warm" "$("${compose[@]}" ps --quiet functions)" ||
  fail_closed 'The functions could not be cut off from the outside network.'

echo "Cherry Seed \"$name\" is ready."
echo "  app: $CS_APP_URL"
echo "  api: $CS_API_URL"
