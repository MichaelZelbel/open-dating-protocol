# Compose quiet mode emits the daemon error without progress messages.
is_bind_conflict() {
  local port="$1" diagnostic="$2"
  local address="127\\.0\\.0\\.1:$port"
  local conflict="Bind for $address failed: port is already allocated"
  local rootless="RootlessKit PortManager\\.AddPort\\(\\): listen tcp4 $address: bind: address already in use"
  local host_bind="failed to bind host port $address/tcp: (.*bind: )?address already in use"
  local daemon_error="^Error response from daemon: .*($conflict|$rootless|$host_bind)[[:space:]]*$"
  [[ -n "$port" && "$diagnostic" != *$'\n'* && "$diagnostic" =~ $daemon_error ]]
}
