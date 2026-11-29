standalone_project() { printf 'cherry-seed-%s\n' "${1##*/}"; }

standalone_settings() {
  local lib="$1/lib.mjs" file="$2"
  shift 2
  node --input-type=module - "$lib" "$file" "$@" <<'JS'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const [, , lib, file, ...keys] = process.argv
const { parseEnv } = await import(pathToFileURL(lib))
// Standalone-owned settings use the instance codec. Leave other dotenv entries to Compose.
const lines = readFileSync(file, 'utf8').split(/\r?\n/)
const values = parseEnv(lines.filter(line => keys.some(key => line.startsWith(key + "='"))).join('\n'))
for (const key of keys) console.log(values[key] ?? '')
JS
}

standalone_compose() {
  local dir="$1" env_file="$2"
  project="$(standalone_project "${env_file%/*}")"
  compose=(docker compose --progress quiet --project-name "$project" --file "$dir/compose.yaml" --env-file "$env_file")
  saved_home="$(standalone_settings "$dir" "$env_file" CS_WITH_HOME 2>/dev/null)" || return
  if [[ "$saved_home" == true ]]; then
    compose+=(--profile home)
  fi
}
