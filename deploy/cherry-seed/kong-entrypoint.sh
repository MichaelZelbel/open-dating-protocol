#!/bin/sh
# Fills the $VARIABLES of the declarative config from the environment, then starts Kong. Adapted from
# supabase/supabase docker/volumes/api/kong-entrypoint.sh at commit 4466cc4e456aabd487699e0873b415f7a076478f
# (Apache-2.0).
export LUA_AUTH_EXPR="\$((headers.authorization ~= nil and headers.authorization:sub(1, 10) ~= 'Bearer sb_' and headers.authorization) or headers.apikey)"
if [ "${CS_CHECK_DIAGNOSTICS:-false}" = true ]; then
  export CS_CHECK_DIAGNOSTICS=true
else
  export CS_CHECK_DIAGNOSTICS=false
fi
awk '{
  result = ""
  rest = $0
  while (match(rest, /\$[A-Za-z_][A-Za-z_0-9]*/)) {
    varname = substr(rest, RSTART + 1, RLENGTH - 1)
    if (varname in ENVIRON) {
      result = result substr(rest, 1, RSTART - 1) ENVIRON[varname]
    } else {
      result = result substr(rest, 1, RSTART + RLENGTH - 1)
    }
    rest = substr(rest, RSTART + RLENGTH)
  }
  print result rest
}' /home/kong/kong.yml > "$KONG_DECLARATIVE_CONFIG"
exec /entrypoint.sh kong docker-start
