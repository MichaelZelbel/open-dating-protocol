# Sourced by install.sh and install-production-authority.sh; not run on its own.
#
# The PDS limits password guessing (30 sign-ins per 5 minutes and 300 per day for one account and address,
# and limits on password-reset mails, also for its own web sign-in page), but only when
# PDS_RATE_LIMITS_ENABLED=true. Apps that sign in for their members from their own server would count
# against one address, so they send the bypass key in the header x-ratelimit-bypass.

# pds_ensure_rate_limits PDS_ENV [announce]
# Adds each of the two settings when it is missing and keeps an existing value, so an operator who wrote
# PDS_RATE_LIMITS_ENABLED=false keeps that. With "announce" it says in one sentence that the limits were
# switched on now. It never prints the key.
pds_ensure_rate_limits() {
  local file="$1" announce="${2:-}" switched_on=false
  [[ -z "$(tail -c 1 "$file")" ]] || printf '\n' >>"$file"
  if ! grep -q '^PDS_RATE_LIMITS_ENABLED=' "$file"; then
    {
      echo '# Limits on password guessing: 30 sign-ins per 5 minutes and 300 per day for one account and address,'
      echo '# and limits on password-reset mails. Write false here to switch every limit off.'
      echo 'PDS_RATE_LIMITS_ENABLED=true'
    } >>"$file"
    switched_on=true
  fi
  if ! grep -q '^PDS_RATE_LIMIT_BYPASS_KEY=' "$file"; then
    {
      echo '# A trusted app that signs in for its members from its own server sends this key in the header'
      echo '# x-ratelimit-bypass. It lifts the limits for that request and gives no other access. Keep it secret.'
      printf 'PDS_RATE_LIMIT_BYPASS_KEY=%s\n' "$(openssl rand -hex 32)"
    } >>"$file"
  fi
  if [[ "$switched_on" == true && "$announce" == announce ]]; then
    echo 'Password guessing is now limited. Apps that sign in for their members from their own server should send the header x-ratelimit-bypass with the value of PDS_RATE_LIMIT_BYPASS_KEY from /etc/open-dating-protocol/pds.env.'
  fi
}

# pds_rate_limit_key PDS_ENV
# Prints the bypass key for an app on this server. A key the app cannot use (too short, or with a space or a
# Windows line ending) is not printed: the app would refuse to run with it. A warning says what to do.
pds_rate_limit_key() {
  local key
  key="$(sed -n 's/^PDS_RATE_LIMIT_BYPASS_KEY=//p' "$1" | tail -n 1)"
  if LC_ALL=C grep -qE '^[!-~]{32,}$' <<<"$key"; then printf '%s\n' "$key"; return; fi
  echo "WARNING: PDS_RATE_LIMIT_BYPASS_KEY in $1 must have at least 32 characters and no spaces. The app runs without it, so while the home limits sign-ins, a member who does a lot at once is asked to wait a few minutes. Write a new value there (openssl rand -hex 32), restart the home as described under \"The bypass key\" in deploy/self-host/README.md, and run this installer again." >&2
}
