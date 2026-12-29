# Sourced by install-home.sh and install-production-authority.sh; not run on its own.

# install_service_packages SOURCE_DIR APP_DIR
# Installs the npm packages the account service needs (SOURCE_DIR holds package.json and package-lock.json).
# npm ci empties node_modules before it downloads anything, so it runs in a folder of its own beside the running
# service's packages, and the new ones take their place only when npm has finished. Called before the service's own
# files are replaced: when the download fails, the installed service is exactly as it was and keeps running.
install_service_packages() {
  local source="$1" app="$2" staged="$2/.packages-new" old="$2/.packages-old"
  # A run that was stopped between the two renames below left the working packages under the old name.
  [[ -d "$app/node_modules" || ! -d "$old" ]] || mv -T -- "$old" "$app/node_modules"
  rm -rf -- "$staged" "$old"
  install -d -m 0755 "$staged"
  install -m 0644 "$source/package.json" "$source/package-lock.json" "$staged/"
  if ! (cd "$staged" && npm ci --omit=dev --ignore-scripts --loglevel=error --no-fund --no-audit >/dev/null); then
    rm -rf -- "$staged"
    echo 'The packages of the account service could not be installed; the reason npm gave is above. The account service on this server was not changed. Check that this server reaches https://registry.npmjs.org and has free disk space, then run this installer again.' >&2
    return 1
  fi
  [[ ! -d "$app/node_modules" ]] || mv -T -- "$app/node_modules" "$old"
  mv -T -- "$staged/node_modules" "$app/node_modules"
  rm -rf -- "$staged" "$old"
}
