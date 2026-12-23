#!/usr/bin/env bash
# End-to-end proof of install-cherry-seed.sh: runs the whole installer, with its test switch --no-email-confirm, in a fresh
# Ubuntu 24.04 machine (a privileged container running systemd), then signs a member up and in through the installed
# instance. Needs Docker that allows privileged containers and network access; takes many minutes.
#   bash tests/e2e-cherry-seed-install.sh
# It installs a real Docker inside the container, so nothing on this machine changes except one container and image,
# both removed at the end.
set -Eeuo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
tag="odp-installer-e2e-$$"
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

docker run -d --name "$tag" --privileged --tmpfs /run --tmpfs /run/lock -v /var/lib/docker -v /var/lib/containerd "$tag" >/dev/null
for _ in $(seq 60); do
  state="$(docker exec "$tag" systemctl is-system-running 2>/dev/null || true)"
  [[ "$state" == running || "$state" == degraded ]] && break
  sleep 1
done
[[ "$state" == running || "$state" == degraded ]] || { echo "FAIL systemd did not start in the container (state: ${state:-none})" >&2; exit 1; }

# The checkout as it is now, including uncommitted changes; the installed service runs from it.
docker exec "$tag" mkdir -p /opt/odp
git -C "$root" ls-files -z --cached --others --exclude-standard | tar -C "$root" --null -T - -cf - | docker exec -i "$tag" tar -C /opt/odp -xf -

echo '==> run the installer in the container'
# The recovery key is shown on a terminal only, and this run has none (its output goes to a log), so the lab
# makes a throwaway key itself and hands the installer only the public half.
recovery_did="$(docker exec "$tag" bash -c 'key=$(mktemp -u /dev/shm/e2e-recovery.XXXXXX); python3 /opt/odp/deploy/self-host/make-recovery-key.py "$key"; rm -f "$key"')"
docker exec "$tag" bash /opt/odp/deploy/self-host/install-cherry-seed.sh --non-interactive --no-email-confirm \
  --name 'E2E Seed' --domain dates.example.test --contact-email ops@example.test --email-from hello@example.test \
  --smtp-url 'smtps://mailer:secret@smtp.example.test:465/' --home local \
  --home-pds-host pds.example.test --home-accounts-host accounts.example.test --recovery-did "$recovery_did" \
  --skip-dns-check --skip-smtp-check >/tmp/"$tag".log 2>&1 || { tail -60 /tmp/"$tag".log >&2; rm -f /tmp/"$tag".log; echo 'FAIL the installer failed' >&2; exit 1; }
grep -q 'WARNING.*without mail' /tmp/"$tag".log || { echo 'FAIL the installer did not warn about unconfirmed sign-ups' >&2; exit 1; }
rm -f /tmp/"$tag".log

echo '==> sign a member up and in through the installed instance'
docker exec -i "$tag" bash -s <<'INNER'
set -Eeuo pipefail
env_file=/var/lib/cherry-seed/e2e-seed/instance.env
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
