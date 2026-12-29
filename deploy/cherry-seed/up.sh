#!/usr/bin/env bash
. "$(dirname -- "$0")/platform-check.sh"
set -Eeuo pipefail

usage() {
  cat <<'USAGE'
Usage: bash deploy/cherry-seed/up.sh [--with-home] [--name NAME] [--port PORT] [--api-port PORT] [--home-port PORT]
         [--app-id ID] [--look ID] [--no-email-confirm]

Needs Linux or WSL, bash 4.4 or newer, Docker with Compose, openssl and Node 22 or newer.

Starts one Cherry Seed instance in Docker: a trimmed Supabase (db, auth, rest, kong, functions,
storage), the migrations, and the app. Only two ports are published, both on 127.0.0.1 (loopback):
the app (--port, default the first free one from 3000) and the API (--api-port, from 54321); with
--with-home a third (--home-port, default 9443 or the next free port) lets a browser reach the home.
Nothing else is reachable from outside and no secret is printed. Ready means the app answers.

  --name NAME     the instance and the app's displayed name (default "Cherry Seed"); a second
                  instance needs another name, and usually its own --port and --api-port
  --port, --api-port, --home-port
                  also change the ports of an instance that already exists, while it is stopped (the addresses
                  that follow from them change too); the other settings stay as they were made
  --app-id ID     the id the app has at its home (default: NAME as a lowercase slug)
  --look ID       the app's look preset: cherry-seed (default), harbour or meadow
  --no-email-confirm
                  sign-ups are confirmed at once. This is already the only mode: no mail server is reachable
                  from the instance, so the flag only says so out loud
  --with-home     also start a local Open Dating home on the same private network (a PDS, a PLC directory,
                  the authority service and three fictional example profiles); the app keeps its members'
                  profiles there, never in its own database. Without it the app has no home, and nobody
                  can save a profile.

Settings other than the ports are fixed when the instance is first made; to change one, remove the instance
(down.sh) and start it again. State (secrets, certificate) is kept in ${XDG_STATE_HOME:-~/.local/state}/cherry-seed/<slug>/
until down.sh removes it; XDG_STATE_HOME chooses another place. The lab certificate is renewed here when it has
less than 7 days left. Start a stopped instance (after a reboot too) with the same command.
Stop one and keep its data: bash deploy/cherry-seed/down.sh --name NAME --keep-data
Remove one with everything it holds (database, files, secrets): bash deploy/cherry-seed/down.sh --name NAME

  --force-installed
                  start an instance although a server installation of that name exists (see below)

An app that deploy/self-host/install-cherry-seed.sh installed on this machine (it has a systemd service
cherry-seed-<slug>.service, and real members) is never started, reset or reconfigured by this script, unless
--force-installed is given.
USAGE
}

name='Cherry Seed' port='' api_port='' home_port='' app_id='' with_home=false look='' no_confirm=false force_installed=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --name) name="${2:?--name needs a value}"; shift 2 ;;
    --port) port="${2:?--port needs a value}"; shift 2 ;;
    --api-port) api_port="${2:?--api-port needs a value}"; shift 2 ;;
    --home-port) home_port="${2:?--home-port needs a value}"; shift 2 ;;
    --force-installed) force_installed=true; shift ;;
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
tools=(node "$here/instance-tools.mjs")
# shellcheck source=deploy/cherry-seed/lab-certificate.sh
source "$here/lab-certificate.sh"
slug="$(node --input-type=module -e "import { slugOf } from '$here/lib.mjs'; console.log(slugOf(process.argv[1]))" "$name")"
project="cherry-seed-$slug"

# The server installer keeps an app with real members under this project name and this service; starting,
# resetting or reconfiguring it from here would put a second copy on top of it. Its documented Remove steps
# delete the service file first, so they are not stopped by this.
unit_file="${CS_SYSTEMD_DIR:-/etc/systemd/system}/cherry-seed-$slug.service"
if [[ -e "$unit_file" && "$force_installed" != true ]]; then
  echo "\"$name\" is an app installed on this server (the service $(basename "$unit_file") exists) and it has real members. Manage it with systemctl, or choose another --name; --force-installed starts it from here anyway." >&2
  exit 1
fi
if [[ -n "$home_port" && "$with_home" != true && ! -s "${XDG_STATE_HOME:-$HOME/.local/state}/cherry-seed/$slug/instance.env" ]]; then
  echo '--home-port belongs to an instance with a home: add --with-home.' >&2
  exit 2
fi

state_root="${XDG_STATE_HOME:-$HOME/.local/state}/cherry-seed"
if ! mkdir -p -- "$state_root" 2>/dev/null || [[ ! -d "$state_root" || ! -w "$state_root" ]]; then
  echo "Cherry Seed cannot write to $state_root, where it keeps the secrets of an instance. Set XDG_STATE_HOME to a folder you can write to, for example: XDG_STATE_HOME=\$HOME/state bash deploy/cherry-seed/up.sh --name \"$name\"" >&2
  exit 1
fi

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
# The ports every instance has chosen (running or not), or with an argument every instance but that slug.
claimed_ports() {
  local file
  for file in "$state_root"/*/instance.env; do
    [[ -e "$file" && "$file" != "$state_root/${1:-}/instance.env" ]] && sed -n "s/^CS_\(APP\|API\|HOME\)_PORT='\(.*\)'$/\2/p" "$file"
  done
  return 0
}
had_instance=false
[[ -s "$state_root/$slug/instance.env" ]] && had_instance=true

state_dir="$("${lib[@]}" init --name "$name" \
  --port "${port:-$(free_port 3000 $(claimed_ports))}" \
  --api-port "${api_port:-$(free_port 54321 $(claimed_ports))}" \
  $([[ "$with_home" == true ]] && echo --home-port "${home_port:-$(free_port 9443 $(claimed_ports))}") \
  ${app_id:+--app-id "$app_id"} ${look:+--look "$look"} \
  $([[ "$no_confirm" == true ]] && echo --no-email-confirm) \
  $([[ "$with_home" == true ]] && echo --with-home))"
env_file="$state_dir/instance.env"
setting() { sed -n "s/^$1='\(.*\)'$/\1/p" "$env_file"; }

export CS_STATE_DIR="$state_dir"
export CS_APP_IMAGE_TAG
# The app image is built from the exported app and the files beside it (deploy/cherry-seed/app-image).
if trees="$(git -C "$repo" rev-parse HEAD:apps/cherry-seed HEAD:deploy/cherry-seed/app-image 2>/dev/null)"; then
  CS_APP_IMAGE_TAG="$(sha1sum <<< "$trees" | cut -c1-12)"
else
  CS_APP_IMAGE_TAG=local
fi
compose=(docker compose --progress quiet --project-name "$project" --file "$here/compose.yaml" --env-file "$env_file")
profiles=()
if [[ "$with_home" == true && "$(setting CS_WITH_HOME)" != true ]]; then
  echo "Instance \"$name\" was made without a home; remove it with down.sh first." >&2
  exit 1
fi
if [[ "$(setting CS_WITH_HOME)" == true ]]; then
  profiles=(--profile home)
  export CS_CHECK_DIAGNOSTICS=true
  # The lab names only exist on the internal network; the gateway answers https there on 8443.
  export CS_FUNCTIONS_SUPABASE_URL=https://supabase.test:8443
else
  export CS_CHECK_DIAGNOSTICS=false
fi

if [[ -n "$("${compose[@]}" "${profiles[@]}" ps --quiet 2>/dev/null)" ]]; then
  echo "Instance \"$name\" is already running. To stop it and keep its data: bash deploy/cherry-seed/down.sh --name \"$name\" --keep-data" >&2
  echo 'Without --keep-data, down.sh deletes the instance with its database, its files and its secrets, and does not ask.' >&2
  exit 1
fi

# A port chosen on the command line replaces the one an existing instance was made with (it is stopped here).
if [[ "$had_instance" == true && -n "$port$api_port$home_port" ]]; then
  "${tools[@]}" set-ports "$state_dir" ${port:+--port "$port"} ${api_port:+--api-port "$api_port"} ${home_port:+--home-port "$home_port"}
fi

api_port="$(setting CS_API_PORT)"
app_port="$(setting CS_APP_PORT)"
home_port="$([[ "$(setting CS_WITH_HOME)" == true ]] && setting CS_HOME_PORT || true)"
others="$(claimed_ports "$slug")"
for published in "app:$app_port:--port" "api:$api_port:--api-port" ${home_port:+"home:$home_port:--home-port"}; do
  IFS=: read -r what number flag <<< "$published"
  if [[ "$(free_port "$number")" != "$number" ]]; then
    echo "Port $number (the $what port of \"$name\") is taken by something else. Choose another with $flag, for example: bash deploy/cherry-seed/up.sh --name \"$name\" $flag $((number + 1))" >&2
    exit 1
  fi
  if grep -qx "$number" <<< "$others"; then
    echo "Port $number (the $what port of \"$name\") is the saved port of another Cherry Seed instance. Choose another with $flag." >&2
    exit 1
  fi
done

# The lab certificate lasts 30 days; one that has less than 7 left (or is missing) is made again.
if ! lab_certificate_valid "$state_dir/tls"; then
  sans="DNS:supabase.test,DNS:accounts.$slug.odp.test,DNS:pds.$slug.odp.test,DNS:accounts.$slug.localhost,DNS:pds.$slug.localhost,DNS:$(setting CS_APP_ID).odp.test"
  make_lab_certificate "$state_dir/tls" "$sans"
fi

# The last lines of the log of every service that is not running well, with every secret of the instance and
# every password in a URL hidden. They are printed before the containers (and their logs) are removed.
show_failures() {
  local id line service state health code logs not_started=''
  for id in $(docker ps -aq --filter "label=com.docker.compose.project=$project" 2>/dev/null); do
    line="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}|{{.State.ExitCode}}' "$id" 2>/dev/null)" || continue
    IFS='|' read -r service state health code <<< "$line"
    [[ "$state" == running && ( -z "$health" || "$health" == healthy ) ]] && continue
    if [[ "$state" == created ]]; then not_started+="${not_started:+, }$service"; continue; fi
    [[ "$state" == exited && "$code" == 0 ]] && continue
    echo "--- $service ($state${health:+, $health}): its last log lines" >&2
    if logs="$(docker logs --tail 25 "$id" 2>&1 | "${tools[@]}" redact "$state_dir")"; then
      echo "$logs" >&2
    else
      echo '(not shown: the log could not be checked for secrets)' >&2
    fi
  done
  [[ -z "$not_started" ]] || echo "--- never started: $not_started" >&2
}

fail_closed() {
  echo "$1 Stopping the instance." >&2
  show_failures
  # The containers go first, with the anonymous volumes of their images; the named volumes (the data) stay.
  local ids
  ids="$(docker ps -aq --filter "label=com.docker.compose.project=$project" 2>/dev/null)" || ids=''
  [[ -z "$ids" ]] || docker rm --force --volumes $ids >/dev/null 2>&1 || true
  "${compose[@]}" "${profiles[@]}" down --remove-orphans >/dev/null 2>&1 || true
  exit 1
}

echo "Building images for \"$name\"..."
if [[ "$(setting CS_WITH_HOME)" == true ]] && ! docker image inspect odp-plc-lab:29f1a70 >/dev/null 2>&1; then
  docker build --quiet --tag odp-plc-lab:29f1a70 --file packages/server/Dockerfile \
    'https://github.com/did-method-plc/did-method-plc.git#29f1a70ee9f6f80a25946cac103b2f745e371334' >/dev/null
fi
if [[ "$(setting CS_WITH_HOME)" == true ]]; then
  bash "$repo/deploy/pds-patched/build.sh" >/dev/null
fi
"${compose[@]}" "${profiles[@]}" build >/dev/null
"${compose[@]}" "${profiles[@]}" up --no-start >/dev/null
[[ "$(docker network inspect --format '{{.Internal}}' "${project}_internal")" == true ]] ||
  fail_closed 'The internal network is not isolated from the outside.'

if [[ "$(setting CS_WITH_HOME)" == true ]]; then
  # The functions need the home's admission Space, which exists once the home has started.
  echo 'Starting the home...'
  "${compose[@]}" "${profiles[@]}" up --detach --wait --wait-timeout 600 home >/dev/null ||
    fail_closed 'The home did not become ready.'
  space_uri="$("${compose[@]}" "${profiles[@]}" exec -T home cat /home-data/space.json | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).spaceUri')"
  "${lib[@]}" home-settings "$state_dir" "$space_uri"
  # home-settings changed what the functions are configured with; recreate them now, not during the final wait.
  "${compose[@]}" "${profiles[@]}" up --no-start >/dev/null
fi

echo "Starting \"$name\"..."
"${compose[@]}" "${profiles[@]}" up --detach --wait --wait-timeout 600 >/dev/null ||
  fail_closed 'The instance did not become ready.'

# The functions download their modules on first use, which needs the `warm` network; once each has loaded
# they run from the cache and the container is left on the internal network alone.
echo 'Loading the functions...'
anon_key="$(setting ANON_KEY)"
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
# A container that was stopped and started again (after a reboot) was already cut off, so only disconnect it when it is attached.
functions_id="$("${compose[@]}" "${profiles[@]}" ps --quiet functions)"
attached="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{"\n"}}{{end}}' "$functions_id")"
if grep -qx "${project}_warm" <<< "$attached"; then
  docker network disconnect "${project}_warm" "$functions_id" ||
    fail_closed 'The functions could not be cut off from the outside network.'
fi

echo "Cherry Seed \"$name\" is ready."
echo "  app: http://localhost:$app_port"
echo "  api: http://api.$slug.localhost:$api_port"
if [[ "$(setting CS_WITH_HOME)" == true ]]; then
  echo "  Before you sign up: trust the certificate $state_dir/tls/ca.pem once, in your browser or operating system."
  echo '  Without that your browser refuses the local home, and a profile cannot be saved.'
else
  echo '  This instance has no home, so nobody can save a profile in it. For one that can: remove it with down.sh and'
  echo '  start it again with --with-home.'
fi
