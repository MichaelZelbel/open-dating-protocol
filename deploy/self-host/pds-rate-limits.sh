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
