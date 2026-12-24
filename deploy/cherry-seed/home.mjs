// The optional local home of one Cherry Seed instance. It runs in the pinned PDS image (which brings the SDK
// the authority service needs) on the instance's internal network, and in order:
//   1. answers https for the home's two names and plain http on loopback for the authority service,
//   2. makes the space authority account and its admission Space,
//   3. starts the authority service for this one app,
//   4. loads three fictional example profiles into the PDS and reads them back,
//   5. writes /home-data/space.json and marks itself ready.
// A restart finds the authority and the examples again. `verify` only reads the examples back and creates nothing.
//
// The kept demo's shared home (lab only) sets CS_PARTNERS_FILE: the authority then serves every app in that file,
// each with the feed token CS_FEED_TOKENS_FILE holds for it, and CS_SAMPLE_HOST makes step 4 load the ten
// fictional samples (deploy/authority-service/examples.mjs) as did:web accounts under that host instead.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { createRequire } from 'node:module'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { registerFeedClient } from './feed-client.mjs'

const pdsPackage = fs.realpathSync('/app/node_modules/@atproto/pds')
const requirePds = createRequire(path.join(pdsPackage, 'package.json'))
const { P256Keypair } = await import(pathToFileURL(requirePds.resolve('@atproto/crypto')).href)

const env = (name) => process.env[name] || assert.fail(`${name} is not set`)
const slug = env('CS_SLUG')
const appId = env('CS_APP_ID')
const homePort = Number(env('CS_HOME_PORT'))
// The kept chat lab (demo/chats-run.sh --keep) names the home by the lab's own https names, with no port.
const pdsHost = process.env.CS_PDS_HOST || `pds.${slug}.localhost:${homePort}`
const handleDomain = `pds.${slug}.odp.test`
const pds = `https://${pdsHost}`
const accounts = `https://${process.env.CS_ACCOUNTS_HOST || `accounts.${slug}.localhost:${homePort}`}`
const dataDir = '/home-data'
const ADMISSION_PORT = 31401
const PDS_LOOPBACK_PORT = 31411
const PLC_LOOPBACK_PORT = 31410
const SPACE_TYPE = 'com.opendatingprotocol.datingSpace'
const PROFILE = 'com.opendatingprotocol.profile'
const LISTING = 'com.opendatingprotocol.listing'
const LISTING_KEY = '3lnkwkpgsaa2x'
const EXAMPLES = 3
const partnersFile = process.env.CS_PARTNERS_FILE
const sampleHost = process.env.CS_SAMPLE_HOST
const SAMPLE_CONFIG_DIR = '/tmp/examples-config'
const readJsonFile = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const SPACE_FILE = path.join(dataDir, 'space.json')
const listeners = []
const children = []

async function json(url, { body, token, headers, method } = {}) {
  const requestHeaders = new Headers(headers)
  if (token) requestHeaders.set('authorization', `Bearer ${token}`)
  if (body !== undefined) requestHeaders.set('content-type', 'application/json')
  const response = await fetch(url, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  })
  const text = await response.text()
  const data = text ? JSON.parse(text) : undefined
  if (!response.ok) {
    throw Object.assign(new Error(`${new URL(url).pathname}: HTTP ${response.status} (${data?.error ?? 'unknown'}, ${data?.message ?? ''})`), { status: response.status, code: data?.error })
  }
  return data
}
const xrpc = (method, query = {}) => `${pds}/xrpc/${method}?${new URLSearchParams(query)}`
const rpc = (method, options, query) => json(xrpc(method, query), options)
const adminHeaders = () => ({ authorization: `Basic ${Buffer.from(`admin:${env('PDS_ADMIN_PASSWORD')}`).toString('base64')}` })

async function waitFor(url) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return
    } catch { /* not up yet */ }
    await delay(500)
  }
  throw new Error(`Service did not start: ${new URL(url).host}`)
}

async function listen(server, port, host) {
  listeners.push(server)
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve))
}
// Passes a request on as it came, header for header: the home's sign-in page checks the browser's own "sec-fetch-*" headers and sets
// several cookies, which a forwarder built on fetch() would change (it makes "sec-fetch-mode" cors and merges the cookies).
function forward(request, response, target, port) {
  const headers = { ...request.headers, host: `${target}:${port}` }
  delete headers.connection
  const upstream = http.request({ hostname: target, port, path: request.url, method: request.method, headers, timeout: 20_000 }, (answer) => {
    response.writeHead(answer.statusCode, answer.headers)
    answer.pipe(response)
  })
  upstream.on('timeout', () => upstream.destroy(new Error('no answer in time')))
  upstream.on('error', (error) => {
    if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'HomeProxyError', message: error.message }))
  })
  request.pipe(upstream)
}

async function startRouting() {
  const tls = { key: fs.readFileSync('/tls/key.pem'), cert: fs.readFileSync('/tls/cert.pem') }
  await listen(https.createServer(tls, (request, response) => {
    if (request.headers.host === pdsHost) return forward(request, response, 'pds', 3000)
    if (request.headers.host === new URL(accounts).host) return forward(request, response, '127.0.0.1', ADMISSION_PORT)
    response.writeHead(404).end()
  }), homePort, '0.0.0.0')
  // The authority service only talks to a PDS and a directory on its own loopback.
  await listen(http.createServer((req, res) => forward(req, res, 'pds', 3000)), PDS_LOOPBACK_PORT, '127.0.0.1')
  await listen(http.createServer((req, res) => forward(req, res, 'plc', 3000)), PLC_LOOPBACK_PORT, '127.0.0.1')
  if (sampleHost) {
    // did:web has no port, so the samples' identity documents are served on 443 under the sample host.
    await listen(https.createServer(tls, (request, response) => {
      const host = request.headers.host
      const document = path.join(dataDir, 'examples', 'did', String(host), 'did.json')
      if (request.url !== '/.well-known/did.json' || !/^demo-[0-9]{2}\./.test(host) || !fs.existsSync(document)) {
        response.writeHead(404).end()
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end(fs.readFileSync(document))
    }), 443, '0.0.0.0')
  }
}

function installAuthoritySource(target) {
  fs.rmSync(target, { recursive: true, force: true })
  fs.cpSync('/code/authority-service', target, { recursive: true, filter: (name) => !name.split(path.sep).includes('node_modules') })
  const sdk = path.join(target, 'node_modules', '@atproto')
  fs.mkdirSync(sdk, { recursive: true })
  for (const name of ['crypto', 'space']) fs.symlinkSync(fs.realpathSync(path.resolve(pdsPackage, '..', name)), path.join(sdk, name), 'dir')
}

async function createAccount(name, password) {
  const { code } = await rpc('com.atproto.server.createInviteCode', { headers: adminHeaders(), body: { useCount: 1 } })
  const recovery = await P256Keypair.create()
  const handle = `${name}.${handleDomain}`
  const session = await rpc('com.atproto.server.createAccount', {
    body: { handle, email: `${name}@example.test`, password, inviteCode: code, recoveryKey: recovery.did() },
  })
  assert.match(session.did, /^did:plc:[a-z2-7]{24}$/)
  return session
}
const signIn = (name, password) => rpc('com.atproto.server.createSession', { body: { identifier: `${name}.${handleDomain}`, password } })
/** The session of an account made earlier; a new account only when the PDS says there is none. */
async function accountFor(name, password) {
  try {
    return await signIn(name, password)
  } catch (error) {
    if (error.status !== 401) throw error
    return createAccount(name, password)
  }
}

const spaceUri = (session, skey) => `at:space/${session.did}/${SPACE_TYPE}/${skey}`
async function ensureSpace(session, skey, policy) {
  const space = spaceUri(session, skey)
  try {
    await rpc('com.atproto.space.getSpace', { token: session.accessJwt }, { space })
  } catch (error) {
    if (error.status !== 400 && error.status !== 404) throw error
    const created = await rpc('com.atproto.space.createSpace', { token: session.accessJwt, body: { spaceType: SPACE_TYPE, skey, policy } })
    assert.equal(created.space, space)
  }
  return space
}

async function startAuthority() {
  // The beta PDS does not advertise Spaces in describeServer; its Spaces methods answer a bad call by name.
  const spaces = await fetch(xrpc('com.atproto.space.getRepo'))
  assert.equal(spaces.status, 400)
  assert.match(await spaces.text(), /Invalid com\.atproto\.space\.getRepo params/)
  const authority = await accountFor('authority', env('CS_SPACE_PASSWORD'))
  const space = await ensureSpace(authority, 'main', { $type: 'com.atproto.memberspace.policy' })
  const source = '/tmp/authority-service'
  installAuthoritySource(source)
  const child = spawn('node', [path.join(source, 'server.mjs')], {
    cwd: source,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env,
      ODP_ADMISSION_PORT: String(ADMISSION_PORT),
      ODP_PDS_URL: `http://127.0.0.1:${PDS_LOOPBACK_PORT}`,
      ODP_PUBLIC_PDS_URL: pds,
      ODP_ACCOUNTS_ORIGIN: accounts,
      ODP_HOME_APP_ID: appId,
      ODP_SPACE_URI: space,
      ODP_SPACE_AUTHORITY_DID: authority.did,
      ODP_SPACE_AUTHORITY_HANDLE: authority.handle,
      ODP_SPACE_AUTHORITY_PASSWORD: env('CS_SPACE_PASSWORD'),
      ODP_ADMISSION_DB: path.join(dataDir, 'admission.sqlite'),
      ODP_ALLOW_LOCAL_PLC: 'true',
      ODP_PLC_URL: `http://127.0.0.1:${PLC_LOOPBACK_PORT}`,
      // the lab's writer has no public address: the service reads its records from the loopback door
      ODP_LAB_WRITER_PDS_URL: `http://127.0.0.1:${PDS_LOOPBACK_PORT}`,
      ODP_APP_ID: appId,
      ODP_APP_NAME: env('CS_NAME'),
      ...(partnersFile ? { ODP_PARTNERS_FILE: partnersFile } : {
        ODP_APP_ORIGIN: `https://${appId}.odp.test`,
        ODP_APP_SUPABASE_URL: env('CS_SUPABASE_URL'),
        ODP_APP_SUPABASE_PUBLIC_KEY: env('ANON_KEY'),
        ODP_APP_SUPABASE_SERVICE_KEY: env('SERVICE_ROLE_KEY'),
        ODP_APP_PUBLIC_JWK: env('CS_APP_PUBLIC_JWK'),
        ODP_APP_WEBHOOK_URL: `${env('CS_SUPABASE_URL')}/functions/v1/odp-bind`,
        ODP_APP_WEBHOOK_TOKEN: env('CS_WEBHOOK_TOKEN'),
      }),
    },
  })
  children.push(child)
  child.once('exit', (code) => {
    console.error(`home: the authority service stopped (${code ?? 'signal'})`)
    stop(1)
  })
  await waitFor(`${accounts}/health`)
  // The app reads this home's profile directory with a token whose hash the service looks up; it is the
  // same token the app's functions hold, so nothing is handed over after start. space.json is written last.
  const feedTokens = partnersFile ? readJsonFile(env('CS_FEED_TOKENS_FILE')) : { [appId]: env('CS_FEED_TOKEN') }
  for (const [id, feedToken] of Object.entries(feedTokens)) {
    registerFeedClient({ dbFile: path.join(dataDir, 'admission.sqlite'), appId: id, token: feedToken, markerFile: SPACE_FILE })
  }
  const registry = await json(`${accounts}/v1/apps`)
  assert.deepEqual(registry.apps.map((app) => app.clientId).sort(), Object.keys(feedTokens).map((id) => `${accounts}/v1/apps/${id}/client-metadata.json`).sort())
  return { authority, space }
}

const exampleAccounts = () => JSON.parse(fs.readFileSync('/code/demo-profiles.json', 'utf8')).accounts.slice(0, EXAMPLES)
const examplePassword = (item) => createHash('sha256').update(`${env('CS_SPACE_PASSWORD')}-${item.id}`).digest('hex')

async function seedExamples() {
  const clientId = `${accounts}/v1/apps/${appId}/client-metadata.json`
  for (const item of exampleAccounts()) {
    const session = await accountFor(`example-${item.id}`, examplePassword(item))
    const space = await ensureSpace(session, 'profile', {
      $type: 'com.atproto.memberspace.policy', publicRead: true, publicWrite: false, allowedApps: [clientId],
    })
    const write = (collection, rkey, record) => rpc('com.atproto.space.putRecord', {
      token: session.accessJwt, body: { space, repo: session.did, collection, rkey, validate: false, record },
    })
    await write(PROFILE, 'self', item.profile)
    await write(LISTING, LISTING_KEY, { $type: LISTING, profile: `${space}/${session.did}/${PROFILE}/self`, ...item.listing })
  }
}

/**
 * Loads the ten fictional samples as did:web accounts under the sample host with the example loader the production
 * homes use, which reads this home's configuration as files; here they are the values the home already holds.
 */
async function loadSamples(authority, space) {
  fs.mkdirSync(SAMPLE_CONFIG_DIR, { recursive: true })
  const write = (name, text) => fs.writeFileSync(path.join(SAMPLE_CONFIG_DIR, name), text)
  write('pds.env', `PDS_HOSTNAME=${sampleHost}\nPDS_ADMIN_PASSWORD=${env('PDS_ADMIN_PASSWORD')}\n`)
  write('authority.env', `ODP_SPACE_AUTHORITY_PASSWORD=${env('CS_SPACE_PASSWORD')}\n`)
  write('admission.env', `ODP_PDS_URL=http://127.0.0.1:${PDS_LOOPBACK_PORT}\n`)
  write('space.json', JSON.stringify({ spaceUri: space, authorityDid: authority.did, authorityHandle: authority.handle }))
  const examples = await import(pathToFileURL('/tmp/authority-service/examples.mjs').href)
  const home = examples.loadHome({ configDir: SAMPLE_CONFIG_DIR, dataDir, fixtureDir: '/code/fixtures' })
  // The PDS names itself with the port a browser uses, and the loader checks the documents against what the PDS recommends.
  home.publicPds = pds
  await examples.load(home)
  return examples.EXAMPLE_IDS.map((id) => ({ ordinal: Number(id), did: examples.exampleDid(id, sampleHost), listingKey: examples.listingKey(id) }))
}

/** Reads every example back from the PDS; creates and changes nothing, and fails when one is missing. */
async function readExamples() {
  const found = []
  for (const item of exampleAccounts()) {
    const session = await signIn(`example-${item.id}`, examplePassword(item))
    const space = spaceUri(session, 'profile')
    const stored = await rpc('com.atproto.space.getRecord', { token: session.accessJwt }, { space, repo: session.did, collection: PROFILE, rkey: 'self' })
    assert.equal(stored.value.displayName, item.profile.displayName, 'An example profile is not what was stored')
    found.push({ did: session.did, handle: session.handle, space, displayName: item.profile.displayName })
  }
  return found
}

async function main() {
  await startRouting()
  await waitFor('http://plc:3000/_health')
  await waitFor(`${pds}/xrpc/_health`)
  const { authority, space } = await startAuthority()
  let examples = []
  let samples
  if (sampleHost) samples = await loadSamples(authority, space)
  else {
    await seedExamples()
    examples = await readExamples()
  }
  fs.writeFileSync(SPACE_FILE, JSON.stringify({ spaceUri: space, authorityDid: authority.did, examples, samples }))
  fs.writeFileSync('/tmp/ready', '')
  console.error('The local home is ready.')
}

const stop = (code = 0) => {
  for (const child of children) child.kill()
  for (const listener of listeners) listener.close()
  process.exit(code)
}
process.on('SIGTERM', () => stop())
process.on('SIGINT', () => stop())
/** Writes a member's profile into the space of their own home account, then reads it back from the PDS. */
async function memberRoundTrip(member) {
  const session = { did: member.did, accessJwt: member.accessJwt }
  assert.equal(member.spaceUri, spaceUri(session, 'profile'), 'The member space is not the profile space')
  const clientId = `${accounts}/v1/apps/${appId}/client-metadata.json`
  const space = await ensureSpace(session, 'profile', {
    $type: 'com.atproto.memberspace.policy', publicRead: true, publicWrite: false, allowedApps: [clientId],
  })
  const record = { $type: PROFILE, displayName: member.displayName }
  await rpc('com.atproto.space.putRecord', {
    token: session.accessJwt, body: { space, repo: session.did, collection: PROFILE, rkey: 'self', validate: false, record },
  })
  const stored = await rpc('com.atproto.space.getRecord', { token: session.accessJwt }, { space, repo: session.did, collection: PROFILE, rkey: 'self' })
  return { did: session.did, displayName: stored.value.displayName }
}

try {
  if (process.argv[2] === 'member') {
    // `node home.mjs member` (run by check.mjs inside the running home): the member's session arrives on stdin, never on the command line.
    const input = JSON.parse(fs.readFileSync(0, 'utf8'))
    console.log(JSON.stringify(await memberRoundTrip(input)))
    process.exit(0)
  }
  if (process.argv[2] === 'verify') {
    // `node home.mjs verify` (run by check.mjs inside the running home): reads every example back from the PDS.
    console.log(JSON.stringify(await readExamples()))
    process.exit(0)
  }
  await main()
} catch (error) {
  console.error(`home: ${error.message}`)
  stop(1)
}
