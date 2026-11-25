#!/usr/bin/env node
// Checks one running Cherry Seed instance: `node deploy/cherry-seed/check.mjs [--name NAME]`.
// Prints only pass or fail lines (names of checks, never a key, token or password); exits 1 on any failure.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readInstance, slugOf, stateDir } from './lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const migrationsDir = path.join(here, '..', '..', 'apps', 'cherry-seed', 'db', 'migrations')

function parseArgs(argv) {
  if (argv.length === 0) return 'Cherry Seed'
  if (argv.length === 2 && argv[0] === '--name') return argv[1]
  console.error('Usage: node deploy/cherry-seed/check.mjs [--name NAME]')
  process.exit(2)
}

const slug = slugOf(parseArgs(process.argv.slice(2)))
const project = `cherry-seed-${slug}`
let instance
try {
  instance = readInstance(stateDir(slug))
} catch {
  console.error(`FAIL no instance named "${slug}" (is it up?)`)
  process.exit(1)
}

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const projectContainers = () => docker('ps', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.ID}}').split('\n').filter(Boolean)
const apiBase = `http://127.0.0.1:${instance.CS_API_PORT}`
const anon = { apikey: instance.ANON_KEY }

const results = []
let exampleIds = []
async function check(label, run) {
  try {
    const failure = await run()
    results.push({ label, ok: !failure, why: failure })
  } catch (error) {
    results.push({ label, ok: false, why: error.message.split('\n')[0] })
  }
}
const status = async (url, headers) => (await fetch(url, { headers, signal: AbortSignal.timeout(10_000) })).status

await check('the app answers', async () => {
  const code = await status(`http://127.0.0.1:${instance.CS_APP_PORT}/`)
  return code < 500 ? undefined : `HTTP ${code}`
})
await check('the API gateway reaches auth', async () => {
  const code = await status(`${apiBase}/auth/v1/health`, anon)
  return code === 200 ? undefined : `HTTP ${code}`
})
await check('the API gateway reaches the database and refuses a request without a key', async () => {
  const withKey = await status(`${apiBase}/rest/v1/profiles?select=id&limit=1`, { ...anon, authorization: `Bearer ${instance.ANON_KEY}` })
  const without = await status(`${apiBase}/rest/v1/profiles?limit=1`)
  return withKey < 500 && without === 401 ? undefined : `with key HTTP ${withKey}, without HTTP ${without}`
})
await check('the API gateway reaches storage', async () => {
  const code = await status(`${apiBase}/storage/v1/bucket`, { ...anon, authorization: `Bearer ${instance.ANON_KEY}` })
  return code < 500 ? undefined : `HTTP ${code}`
})
await check('the functions answer', async () => {
  for (const name of ['odp-bind', 'odp-managed']) {
    const code = await status(`${apiBase}/functions/v1/${name}`, anon)
    if (code >= 500) return `${name} HTTP ${code}`
  }
})
await check('every migration is applied', () => {
  const files = fs.readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')).length
  const db = projectContainers().find((id) => docker('inspect', '--format', '{{index .Config.Labels "com.docker.compose.service"}}', id) === 'db')
  const applied = Number(docker('exec', db, 'psql', '-U', 'postgres', '-tAc', 'select count(*) from private.local_migrations'))
  return applied === files ? undefined : `${applied} of ${files} applied`
})
await check('only the app and API ports are published, on loopback', () => {
  const bindings = projectContainers().flatMap((id) => Object.values(JSON.parse(docker('inspect', '--format', '{{json .NetworkSettings.Ports}}', id))).flat().filter(Boolean))
  const outside = bindings.filter((binding) => binding.HostIp !== '127.0.0.1')
  const ports = new Set(bindings.map((binding) => binding.HostPort))
  const expected = new Set([instance.CS_APP_PORT, instance.CS_API_PORT])
  return outside.length === 0 && ports.size === expected.size && [...ports].every((port) => expected.has(port)) ? undefined : 'a port is published that should not be, or not on 127.0.0.1'
})
await check('the internal network has no route out', () =>
  docker('network', 'inspect', '--format', '{{.Internal}}', `${project}_internal`) === 'true' ? undefined : 'not internal')
await check('the functions have no network but the internal one', () => {
  const id = projectContainers().find((candidate) => docker('inspect', '--format', '{{index .Config.Labels "com.docker.compose.service"}}', candidate) === 'functions')
  const networks = Object.keys(JSON.parse(docker('inspect', '--format', '{{json .NetworkSettings.Networks}}', id)))
  return networks.length === 1 && networks[0] === `${project}_internal` ? undefined : 'attached to another network'
})

if (instance.CS_WITH_HOME === 'true') {
  const home = () => projectContainers().find((id) => docker('inspect', '--format', '{{index .Config.Labels "com.docker.compose.service"}}', id) === 'home')
  const inHome = (...args) => docker('exec', home(), ...args)
  const homeStatus = (url) => inHome('node', '-e', `fetch(process.argv[1]).then((r) => console.log(r.status))`, url)
  await check('the home answers for its account service and its PDS', () => {
    const accounts = homeStatus(`https://accounts.${slug}.odp.test/health`)
    const pds = homeStatus(`https://pds.${slug}.odp.test/xrpc/_health`)
    return accounts === '200' && pds === '200' ? undefined : `accounts HTTP ${accounts}, PDS HTTP ${pds}`
  })
  await check('the example profiles are readable from the home PDS and the app is registered there', () => {
    const examples = JSON.parse(inHome('node', '/code/home.mjs', 'verify'))
    const config = homeStatus(`https://accounts.${slug}.odp.test/v1/apps`)
    if (examples.length === 0 || config !== '200') return 'no example profile or no app registered'
    exampleIds = examples.flatMap((example) => [example.did, example.handle, example.space, example.displayName])
  })
  await check('no example profile is in the app database', () => {
    if (exampleIds.length === 0) return 'no example to look for'
    const dump = docker('exec', projectContainers().find((id) => docker('inspect', '--format', '{{index .Config.Labels "com.docker.compose.service"}}', id) === 'db'),
      'pg_dump', '-U', 'postgres', '--data-only', '--schema=public', '--schema=private', '--schema=auth')
    return exampleIds.some((id) => dump.includes(id)) ? 'an example profile appears in the database' : undefined
  })
}

for (const { label, ok, why } of results) console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : ` (${why})`}`)
process.exit(results.every((result) => result.ok) ? 0 : 1)
