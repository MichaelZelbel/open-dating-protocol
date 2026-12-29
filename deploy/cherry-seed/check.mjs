#!/usr/bin/env node
// Checks one running Cherry Seed instance: `node deploy/cherry-seed/check.mjs [--name NAME]`.
// Prints only pass or fail lines (names of checks, never a key, token or password); exits 1 on any failure.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { accountCallHeaders, OPEN_ACCOUNT, signUpData } from './app-page.mjs'
import { collectorDiagnosticsEnv } from './managed-check-diagnostics.mjs'
import { forEveryone, removeAll } from './check-steps.mjs'
import { homeProfileCheck, openOwnerSession } from './managed-check.mjs'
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
    if (Array.isArray(failure)) {
      // A step for both test accounts: each account that failed is its own line, the first one under the plain label.
      if (failure.length === 0) results.push({ label, ok: true })
      for (const { name, first, why } of failure) results.push({ label: first ? label : `${label} for ${name}`, ok: false, why })
    } else {
      results.push({ label, ok: !failure, why: failure })
    }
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
// The walk the contract names, through the instance's own API as the app does it: two test accounts sign up and
// sign in, each makes a profile and reads it back, the second finds the first in Browse and likes it, the first
// answers yes, and they exchange a chat message. The accounts are deleted at the end.
function request(path, { token, method = 'POST', body, headers } = {}) {
  return fetch(`${apiBase}${path}`, {
    method,
    headers: { ...anon, 'content-type': 'application/json', authorization: `Bearer ${token ?? instance.ANON_KEY}`, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  })
}
async function api(path, options) {
  const response = await request(path, options)
  const text = await response.text()
  const data = text ? JSON.parse(text) : undefined
  if (!response.ok) throw new Error(`${path.split('?')[0]}: HTTP ${response.status} ${data?.message ?? data?.msg ?? ''}`.trim())
  return data
}
const rpc = (fn, token, args) => api(`/rest/v1/rpc/${fn}`, { token, body: args ?? {} })
const marker = randomBytes(4).toString('hex')
const people = [
  { name: 'Checka', age: 29, gender: 'Woman', seeks: 'Man' },
  { name: 'Checkb', age: 31, gender: 'Man', seeks: 'Woman' },
].map((person) => ({ ...person, email: `${person.name.toLowerCase()}-${marker}@example.test`, password: randomBytes(18).toString('base64url'), headline: `${person.name} ${marker}` }))
const [first, second] = people
const toDelete = []

async function signUpAndIn(person) {
  const user = await api('/auth/v1/signup', { body: { email: person.email, password: person.password, data: signUpData(person) } })
  toDelete.push(user.user?.id ?? user.id)
  const session = await api('/auth/v1/token?grant_type=password', { body: { email: person.email, password: person.password } })
  person.token = session.access_token
  const account = await rpc('my_account', person.token)
  return account.email === person.email ? undefined : 'the account read back is not the one made'
}
async function makeProfile(person) {
  await rpc('finish_wizard', person.token, {
    p_household: { kind: 'single', me: { genders: [person.gender] }, partners: [] },
    p_listing: { meet: [person.seeks], open_to: ['dating'], where: ['vrchat'], headline: person.headline },
  })
  const [light] = await api(`/rest/v1/listings?select=id,headline&headline=eq.${encodeURIComponent(person.headline)}`, { token: person.token, method: 'GET' })
  person.lightId = light?.id
  return light?.headline === person.headline ? undefined : 'the profile was not read back'
}
// With a home, the profile lands there: the app's functions open the member's account on the home and, as they do for
// the browser, write the profile into the member's own space on the home's PDS and read it back from there.
async function profileOnHome(person) {
  const { session, failure, collectorStatus } = await openOwnerSession((id) => request('/functions/v1/odp-managed', {
    token: person.token, body: OPEN_ACCOUNT, headers: { 'x-cherry-seed-check-id': id },
  }), project)
  if (failure) {
    if (process.env[collectorDiagnosticsEnv] === '1') console.error(collectorStatus)
    return failure
  }
  const profile = { space: session.spaceUri, repo: session.did, collection: 'com.opendatingprotocol.profile', rkey: 'self' }
  const inAccount = (method, { query, body } = {}) => api('/functions/v1/odp-managed', { token: person.token, body, headers: accountCallHeaders(session, method, query) })
  await inAccount('com.atproto.space.putRecord', { body: { ...profile, validate: false, record: { $type: profile.collection, displayName: person.headline } } })
  const stored = await inAccount('com.atproto.space.getRecord', { query: profile })
  return stored.value?.displayName === person.headline ? undefined : 'the profile read back from the home is not the one written'
}
async function browseLikeMatchChat() {
  const found = await api(`/rest/v1/listings?select=id&headline=eq.${encodeURIComponent(first.headline)}`, { token: second.token, method: 'GET' })
  if (found.length !== 1) return 'the second account does not find the first in Browse'
  const knock = await rpc('send_like', second.token, { p_listing_id: first.lightId, p_reason: 'Hello from the check, shall we talk?' })
  const answered = await rpc('answer_like', first.token, { p_like_id: knock.id, p_answer: 'yes' })
  if (answered?.status !== 'matched' && !(await rpc('list_conversations', first.token)).length) return 'liking back did not open a chat'
  const [conversation] = await rpc('list_conversations', first.token)
  await rpc('send_message', first.token, { p_conversation_id: conversation.id, p_text: `Hi, this is ${marker}` })
  const read = await rpc('read_messages', second.token, { p_conversation_id: conversation.id })
  return read.messages.some((message) => message.text === `Hi, this is ${marker}`) ? undefined : 'the message did not arrive'
}
await check('a test account signs up and signs in', () => forEveryone(people, signUpAndIn))
await check('each account makes a profile and reads it back', () => forEveryone(people, makeProfile))
if (instance.CS_WITH_HOME === 'true') {
  await check(homeProfileCheck, () => forEveryone(people, profileOnHome))
}
await check('the second account finds the first in Browse, likes it, matches and chats', browseLikeMatchChat)
await check('the test accounts are removed', async () => {
  // Every account is tried, so a failed removal of the first never leaves the second one behind.
  const failed = await removeAll(toDelete.filter(Boolean), (id) => api(`/auth/v1/admin/users/${id}`, { token: instance.SERVICE_ROLE_KEY, method: 'DELETE' }))
  return failed ?? (toDelete.length === people.length ? undefined : 'a test account was not made')
})

await check('every migration is applied', () => {
  const files = fs.readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')).length
  const db = projectContainers().find((id) => docker('inspect', '--format', '{{index .Config.Labels "com.docker.compose.service"}}', id) === 'db')
  const applied = Number(docker('exec', db, 'psql', '-U', 'postgres', '-tAc', 'select count(*) from private.local_migrations'))
  return applied === files ? undefined : `${applied} of ${files} applied`
})
await check('only the app and API ports (and the home\'s) are published, on loopback', () => {
  const bindings = projectContainers().flatMap((id) => Object.values(JSON.parse(docker('inspect', '--format', '{{json .NetworkSettings.Ports}}', id))).flat().filter(Boolean))
  const outside = bindings.filter((binding) => binding.HostIp !== '127.0.0.1')
  const ports = new Set(bindings.map((binding) => binding.HostPort))
  const expected = new Set([instance.CS_APP_PORT, instance.CS_API_PORT, ...(instance.CS_WITH_HOME === 'true' ? [instance.CS_HOME_PORT] : [])])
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
    const accounts = homeStatus(`https://accounts.${slug}.localhost:${instance.CS_HOME_PORT}/health`)
    const pds = homeStatus(`https://pds.${slug}.localhost:${instance.CS_HOME_PORT}/xrpc/_health`)
    return accounts === '200' && pds === '200' ? undefined : `accounts HTTP ${accounts}, PDS HTTP ${pds}`
  })
  await check('the example profiles are readable from the home PDS and the app is registered there', () => {
    const examples = JSON.parse(inHome('node', '/code/home.mjs', 'verify'))
    const config = homeStatus(`https://accounts.${slug}.localhost:${instance.CS_HOME_PORT}/v1/apps`)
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
if (instance.CS_WITH_HOME !== 'true') {
  console.log('NOTE this instance has no home, so a member cannot save a profile in the app. Start one with up.sh --with-home for that.')
}
process.exit(results.every((result) => result.ok) ? 0 : 1)
