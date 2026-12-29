# Sourced by install.sh, install-home.sh, install-cherry-seed.sh and install-production-authority.sh; not run on its own.
#
# The account server runs as its own locked system account, never as a login account. On most Linux
# servers number 1000 is the first ordinary login account, and any process of the same number can read
# the container's environment (/proc/<pid>/environ) and its files (/proc/<pid>/root). A system account
# has no login and no shell, so nobody else shares its number.
PDS_USER='odp-pds'

# The backup and the health checks use the same lock. Hold it while the server is stopped, its data is
# given a new owner and its Compose file is replaced, so that a backup cannot start the server in the middle.
# Nothing the installers call while they hold it takes it again (health.sh and the account service check
# only wait for it, and give up quietly).
pds_take_lock() {
  local seconds="${ODP_PDS_LOCK_WAIT:-600}"
  exec 9>"${ODP_PDS_LOCK:-/run/odp-pds.lock}"
  flock -n 9 && return 0
  echo "The PDS is busy (a backup is probably running). Waiting for it to finish, at most $seconds seconds." >&2
  flock -w "$seconds" 9 || {
    echo 'The PDS is still busy (a backup is probably running). No data is lost. Run this again in a few minutes.' >&2
    return 1
  }
}
pds_release_lock() {
  exec 9>&-
}

# pds_refuse_alpha_data DATA_DIR
# A home that ran the Spaces alpha is not updated in place: the beta server starts on its data but never becomes
# healthy, and the home would be down. Called before anything is changed. The table named here was made by the alpha
# only. A database that is missing or cannot be read is not alpha data; the installer's own checks deal with it.
pds_refuse_alpha_data() {
  python3 - "$1/account.sqlite" <<'PY' || return 0
import sqlite3, sys
try:
    db = sqlite3.connect(f'file:{sys.argv[1]}?mode=ro', uri=True, timeout=10)
    found = db.execute("select 1 from sqlite_master where type = 'table' and name = 'kem_key_backfill_lease'").fetchone()
except sqlite3.Error:
    found = None
raise SystemExit(0 if found else 1)
PY
  echo 'This home still holds data of the Spaces alpha. The Spaces beta cannot run on it, so this home cannot be updated in place.' >&2
  echo 'Nothing was changed. Set up a new home and move the accounts to it: docs/ACCOUNT-MIGRATION.md.' >&2
  return 1
}

# Rewrites one KEY=value line of an env file, or appends it. The new file replaces the old one in one step,
# keeps its owner and mode, and no other line changes.
pds_set_env_line() {
  local file="$1" key="$2" value="$3" temporary
  temporary="$(mktemp "$(dirname -- "$file")/.$(basename -- "$file").XXXXXX")"
  awk -v key="$key" -v value="$value" '
    index($0, key "=") == 1 { if (!done) print key "=" value; done = 1; next }
    { print }
    END { if (!done) print key "=" value }
  ' "$file" >"$temporary"
  chmod --reference="$file" "$temporary"
  chown --reference="$file" "$temporary"
  mv -f -- "$temporary" "$file"
}

# pds_ensure_run_as DEPLOY_ENV DATA_DIR
# Creates the account when it is missing, writes PDS_RUN_AS=uid:gid into deploy.env, and gives the data
# directory to that account. The caller holds the lock (pds_take_lock) and puts the new Compose file in place
# right afterwards. Nothing is done when deploy.env and every file already match, so a second run does not
# stop the server. deploy.env is written first: a run that stops half way is finished by running it again,
# because the check below looks at every file, not only at the top directory.
pds_ensure_run_as() {
  local deploy_env="$1" data="$2" entry uid gid uid_min wanted current
  entry="$(getent passwd "$PDS_USER" || true)"
  if [[ -z "$entry" ]]; then
    useradd --system --user-group --no-create-home --shell /usr/sbin/nologin "$PDS_USER"
    entry="$(getent passwd "$PDS_USER")"
  fi
  IFS=: read -r _ _ uid gid _ <<<"$entry"
  uid_min="$(awk '$1 == "UID_MIN" { print $2 }' "${ODP_LOGIN_DEFS:-/etc/login.defs}" 2>/dev/null | tail -n 1 || true)"
  [[ "$uid_min" =~ ^[0-9]+$ ]] || uid_min=1000
  if [[ ! "$uid" =~ ^[0-9]+$ || ! "$gid" =~ ^[0-9]+$ ]] || (( uid == 0 || gid == 0 || uid >= uid_min )); then
    echo "The account named $PDS_USER exists but is not a system account, so the PDS will not run as it. Rename or remove it, then run this again." >&2
    return 1
  fi
  wanted="$uid:$gid"
  current="$(sed -n 's/^PDS_RUN_AS=//p' "$deploy_env" | tail -n 1)"
  if [[ "$current" == "$wanted" && -z "$(find "$data" \( ! -uid "$uid" -o ! -gid "$gid" \) -print -quit)" ]]; then
    return 0
  fi
  echo "Giving the PDS data to the account $PDS_USER ($wanted)."
  [[ "$current" == "$wanted" ]] || pds_set_env_line "$deploy_env" PDS_RUN_AS "$wanted"
  if [[ "$(docker inspect --format '{{.State.Running}}' odp-pds 2>/dev/null || true)" == 'true' ]]; then
    docker stop --time 60 odp-pds >/dev/null
  fi
  chown -hR "$wanted" "$data"
}
