#!/usr/bin/env bash
# End-to-end proof of install-cherry-seed.sh: runs the whole installer, with its test switch --no-email-confirm, in a fresh
# Ubuntu 24.04 machine (a privileged container running systemd), then signs a member up and in through the installed
# instance. Needs Docker that allows privileged containers and network access; takes many minutes.
#   bash tests/e2e-cherry-seed-install.sh
# It installs a real Docker inside the container, so nothing on this machine changes except one container and image,
# both removed at the end.
# It registers no identity outside: the home gets a private PLC directory inside the container, through the private
# directory switch of install-home.sh, and the names of the public one, of the network's crawler and of the certificate
# issuers lead nowhere. The network is needed only to download packages and images.
set -Eeuo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
tag="odp-installer-e2e-$$"
plc_image='odp-plc-lab:29f1a70'
plc_port=2582
cleanup() { docker rm -fv "$tag" >/dev/null 2>&1 || true; docker rmi "$tag" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker build --quiet --tag "$tag" - <<'DOCKERFILE' >/dev/null
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends systemd systemd-sysv dbus ca-certificates curl sudo python3 \
    && rm -rf /var/lib/apt/lists/*
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
DOCKERFILE

if ! docker image inspect "$plc_image" >/dev/null 2>&1; then
  docker build --quiet --tag "$plc_image" --file packages/server/Dockerfile \
    'https://github.com/did-method-plc/did-method-plc.git#29f1a70ee9f6f80a25946cac103b2f745e371334' >/dev/null
fi

nowhere=()
for name in plc.directory bsky.network acme-v02.api.letsencrypt.org acme-staging-v02.api.letsencrypt.org acme.zerossl.com; do
  nowhere+=(--add-host "$name:127.0.0.1")
done
docker run -d --name "$tag" "${nowhere[@]}" --privileged --tmpfs /run --tmpfs /run/lock -v /var/lib/docker -v /var/lib/containerd "$tag" >/dev/null
for _ in $(seq 60); do
  state="$(docker exec "$tag" systemctl is-system-running 2>/dev/null || true)"
  [[ "$state" == running || "$state" == degraded ]] && break
  sleep 1
done
[[ "$state" == running || "$state" == degraded ]] || { echo "FAIL systemd did not start in the container (state: ${state:-none})" >&2; exit 1; }

# The checkout as it is now, including uncommitted changes; the installed service runs from it.
docker exec "$tag" mkdir -p /opt/odp
git -C "$root" ls-files -z --cached --others --exclude-standard | tar -C "$root" --null -T - -cf - | docker exec -i "$tag" tar -C /opt/odp -xf -

echo '==> start a private PLC directory in the container'
# The same first step the installer takes; the directory needs its Docker.
docker exec "$tag" bash /opt/odp/deploy/self-host/install-prerequisites.sh >/dev/null
docker save "$plc_image" | docker exec -i "$tag" docker load --quiet >/dev/null
docker exec -i "$tag" env PLC_IMAGE="$plc_image" PLC_PORT="$plc_port" bash -s <<'INNER'
set -Eeuo pipefail
net=odp-spaces-alpha-safe-net  # the names install-home.sh expects of a private directory
plc=odp-spaces-alpha-safe-plc
pg=odp-spaces-alpha-safe-pg
docker network create --internal --subnet 172.31.250.0/24 "$net" >/dev/null
docker run -d --name "$pg" --network "$net" -e POSTGRES_USER=plc -e POSTGRES_PASSWORD=plc -e POSTGRES_DB=plc \
  postgres@sha256:81e77a4833487b8132fe4b00bedd39dc3f74b8641e387f19312a48f7de218c2e >/dev/null
for _ in $(seq 60); do docker exec "$pg" pg_isready -h "$pg" -U plc -d plc >/dev/null 2>&1 && break; sleep 1; done
db='{"username":"plc","password":"plc","host":"'"$pg"'","port":"5432","database":"plc"}'
docker run -d --name "$plc" --network "$net" --ip 172.31.250.10 -e DB_CREDS_JSON="$db" -e DB_MIGRATE_CREDS_JSON="$db" \
  -e ENABLE_MIGRATIONS=true -e OTEL_SDK_DISABLED=true -e PORT=3000 "$PLC_IMAGE" >/dev/null
# The account service runs outside Docker and reaches the directory on this machine's own address only.
systemd-run --quiet --unit=private-plc --socket-property=ListenStream="127.0.0.1:$PLC_PORT" \
  /usr/lib/systemd/systemd-socket-proxyd 172.31.250.10:3000
for _ in $(seq 60); do curl --silent --fail --max-time 2 "http://127.0.0.1:$PLC_PORT/_health" >/dev/null && exit 0; sleep 1; done
echo 'FAIL the private PLC directory did not start' >&2; exit 1
INNER
private_plc=(-e ODP_LAB_PLC_NETWORK=odp-spaces-alpha-safe-net -e ODP_LAB_PLC_HOST_URL="http://127.0.0.1:$plc_port")

echo '==> run the installer in the container'
# The recovery key is shown on a terminal only, and this run has none (its output goes to a log), so the lab
# makes a throwaway key itself and hands the installer only the public half.
recovery_did="$(docker exec "$tag" bash -c 'key=$(mktemp -u /dev/shm/e2e-recovery.XXXXXX); python3 /opt/odp/deploy/self-host/make-recovery-key.py "$key"; rm -f "$key"')"
# An apostrophe in the name and in the mail password (%27) must not stop the install.
install_args=(--non-interactive --no-email-confirm
  --name "Anna's E2E" --domain dates.example.test --contact-email ops@example.test --email-from hello@example.test
  --smtp-url "smtps://mailer:se%27cret@smtp.example.test:465/" --home local
  --home-pds-host pds.example.test --home-accounts-host accounts.example.test --recovery-did "$recovery_did"
  --skip-dns-check --skip-smtp-check)
docker exec "${private_plc[@]}" "$tag" bash /opt/odp/deploy/self-host/install-cherry-seed.sh "${install_args[@]}" >/tmp/"$tag".log 2>&1 || { tail -60 /tmp/"$tag".log >&2; rm -f /tmp/"$tag".log; echo 'FAIL the installer failed' >&2; exit 1; }
grep -q 'WARNING.*without mail' /tmp/"$tag".log || { echo 'FAIL the installer did not warn about unconfirmed sign-ups' >&2; exit 1; }
rm -f /tmp/"$tag".log

echo '==> the home registered its identity in the private directory only'
docker exec -i "$tag" env PLC_PORT="$plc_port" bash -s <<'INNER'
set -Eeuo pipefail
[[ "$(docker exec odp-pds printenv PDS_DID_PLC_URL)" == 'http://odp-spaces-alpha-safe-plc:3000' ]] || { echo 'FAIL the home uses another directory' >&2; exit 1; }
[[ -z "$(docker exec odp-pds printenv PDS_CRAWLERS || true)" ]] || { echo 'FAIL the home would announce itself to a crawler' >&2; exit 1; }
did="$(sed -n 's/^ODP_SPACE_AUTHORITY_DID=//p' /etc/open-dating-protocol/admission.env)"
curl --silent --fail --max-time 10 "http://127.0.0.1:$PLC_PORT/$did" | grep -q "\"$did\"" || { echo 'FAIL the private directory does not know the home' >&2; exit 1; }
echo 'PASS nothing was registered outside'
INNER

echo '==> sign a member up and in through the installed instance'
docker exec -i "$tag" bash -s <<'INNER'
set -Eeuo pipefail
env_file=/var/lib/cherry-seed/anna-s-e2e/instance.env
anon="$(sed -n "s/^ANON_KEY='\(.*\)'$/\1/p" "$env_file")"
api="http://127.0.0.1:$(sed -n "s/^CS_API_PORT='\(.*\)'$/\1/p" "$env_file")"
body='{"email":"member@example.test","password":"correct-horse-battery-9"}'
auth=(--silent --show-error --fail-with-body -H "apikey: $anon" -H 'Content-Type: application/json' -d "$body")
signup="$(curl "${auth[@]}" "$api/auth/v1/signup")"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d.get("access_token") or d.get("confirmed_at"), d' "$signup"
token="$(curl "${auth[@]}" "$api/auth/v1/token?grant_type=password")"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["access_token"] and d["user"]["email"]=="member@example.test"' "$token"
echo 'PASS the member signed up and signed in'
INNER

echo '==> the app holds the key that lifts its home'"'"'s sign-in limits'
docker exec -i "$tag" bash -s <<'INNER'
set -Eeuo pipefail
grep -qx 'PDS_RATE_LIMITS_ENABLED=true' /etc/open-dating-protocol/pds.env
key="$(sed -n 's/^PDS_RATE_LIMIT_BYPASS_KEY=//p' /etc/open-dating-protocol/pds.env)"
functions="$(docker ps --quiet --filter label=com.docker.compose.project=cherry-seed-anna-s-e2e --filter label=com.docker.compose.service=functions)"
# What the running server of the app reads, not what a file says.
[[ ${#key} -ge 32 ]] && docker exec "$functions" printenv ODP_HOMES |
  KEY="$key" python3 -c 'import json,os,sys; sys.exit(json.load(sys.stdin)["homes"][0].get("rateLimitKey") != os.environ["KEY"])' \
  || { echo 'FAIL the app has no key, so its home would refuse a busy member after 30 actions in five minutes' >&2; exit 1; }
echo 'PASS the app has the key of its home'
INNER

echo '==> the nightly snapshot exists and its timers are on'
docker exec -i "$tag" bash -s <<'INNER'
set -Eeuo pipefail
snap=/var/lib/open-dating-protocol/apps/anna-s-e2e
for f in snapshot.json SHA256SUMS database.dump vault.dump pgsodium_root.key storage.tar instance.env; do test -s "$snap/$f" || { echo "FAIL snapshot lacks $f" >&2; exit 1; }; done
systemctl is-enabled cherry-seed-backup@anna-s-e2e.timer cherry-seed-backup-check@anna-s-e2e.timer >/dev/null
/opt/open-dating-protocol-pds/cherry-seed-app-backup.sh --check anna-s-e2e
echo 'PASS the snapshot is there and fresh, the timers are enabled'
INNER

echo '==> a rerun with other ports applies them'
docker exec "${private_plc[@]}" "$tag" bash /opt/odp/deploy/self-host/install-cherry-seed.sh "${install_args[@]}" --app-port 3105 --api-port 54105 >/tmp/"$tag".log 2>&1 \
  || { tail -60 /tmp/"$tag".log >&2; rm -f /tmp/"$tag".log; echo 'FAIL the rerun failed' >&2; exit 1; }
rm -f /tmp/"$tag".log
docker exec "$tag" grep -q "^CS_API_PORT='54105'" /var/lib/cherry-seed/anna-s-e2e/instance.env \
  || { echo 'FAIL the rerun did not apply the new ports' >&2; exit 1; }
docker exec "$tag" curl --silent --fail --max-time 30 "http://127.0.0.1:54105/auth/v1/health" -H "apikey: $(docker exec "$tag" sed -n "s/^ANON_KEY='\(.*\)'$/\1/p" /var/lib/cherry-seed/anna-s-e2e/instance.env)" >/dev/null \
  || { echo 'FAIL the app does not answer on the new API port' >&2; exit 1; }
echo 'PASS the new ports are applied'
