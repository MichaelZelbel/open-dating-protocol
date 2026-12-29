import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { createRequire } from 'node:module'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

// Isolated lab: home A is a member's primary home, home B her standby, home C an
// alternative standby. Every identity is fictional and lives in a private PLC directory.
const pdsPackage = fs.realpathSync('/app/node_modules/@atproto/pds')
const requirePds = createRequire(path.join(pdsPackage, 'package.json'))
const loadSdk = name => import(pathToFileURL(requirePds.resolve(name)).href)
const { P256Keypair } = await loadSdk('@atproto/crypto')
const { jsonToLex } = await loadSdk('@atproto/lex-json')
const {
  CLIENT_ATTESTATION_TYP, COMMIT_MAC_PROFILE, createSpaceSigHeaders, encapsulate, formatMacRequest, RECORD_MAC_PROFILE, spaceHostAud, verifyRecord,
} = await loadSdk('@atproto/space')
const PROFILE = 'com.opendatingprotocol.profile'
const LISTING = 'com.opendatingprotocol.listing'
const SPACE = 'com.opendatingprotocol.datingSpace'
const LISTING_KEY = '3lnkwkpgsaa2x'
const CHAT_SPACE = 'com.opendatingprotocol.chatSpace'
const CHAT = 'com.opendatingprotocol.chat'
const CHAT_MESSAGE = 'com.opendatingprotocol.chatMessage'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=', 'base64')
const mp4 = fs.readFileSync('/code/fixtures/demo-clip.mp4')
const PLC_LOCAL = 'http://127.0.0.1:31410'

const apps = [
  { id: 'cherishly', name: 'Cherishly' },
  { id: 'city-walks', name: 'City Walks' },
  { id: 'world-hangouts', name: 'World Hangouts' },
].map(app => ({
  ...app,
  origin: `https://${app.id}.odp.test`,
  keys: generateKeyPairSync('ec', { namedCurve: 'P-256' }),
  eligibilitySecret: randomBytes(32).toString('base64url'),
}))
const [cherishly, cityWalks, worldHangouts] = apps
const homes = [
  { id: 'a', name: 'Cherishly home', admin: process.env.ODP_DEMO_ADMIN_A, port: 31401, pdsPort: 31411, standbyPort: 31421, homeApp: cherishly },
  { id: 'b', name: 'Open Dating Protocol', admin: process.env.ODP_DEMO_ADMIN_B, port: 31402, pdsPort: 31412, standbyPort: 31422, homeApp: cherishly },
  { id: 'c', name: 'Open Meet', admin: process.env.ODP_DEMO_ADMIN_C, port: 31403, pdsPort: 31413, standbyPort: 31423, homeApp: worldHangouts },
].map(home => ({
  ...home,
  hostname: `pds-${home.id}.odp.test`,
  pds: `https://pds-${home.id}.odp.test`,
  upstream: `pds-${home.id}`,
  accounts: `https://accounts-${home.id}.odp.test`,
  password: randomBytes(32).toString('base64url'),
  feedTokens: new Map(),
}))
const [homeA, homeB, homeC] = homes
const members = [
  // River and Rowan have chats (Rowan only a few), Ash none: an account without a chat Space must keep working.
  { label: 'Example: River', handle: 'river', home: homeA, about: 'An evening in the park.', chatMessages: 230, giveEmail: true },
  { label: 'Example: Rowan', handle: 'rowan', home: homeA, about: 'A walk through the city.', chatMessages: 3 },
  { label: 'Example: Ash', handle: 'ash', home: homeA, about: 'A quiet virtual world.' },
].map(member => ({
  ...member,
  app: cherishly,
  password: randomBytes(32).toString('base64url'),
  consentToken: randomBytes(32).toString('base64url'),
  standbyClients: new Set(),
  delivery: new Map(),
}))
const [river, rowan, ash] = members
const byHomeApp = (home, app) => `${home.accounts}/v1/apps/${app.id}/client-metadata.json`
const children = []
const listeners = []
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-standby-lab-'))
const authoritySource = path.join(scratch, 'authority-service')
const standbySource = path.join(scratch, 'standby-service')
const checks = []
const pass = message => { checks.push(message); console.log(`  ok  ${message}`) }
const step = message => console.log(`\n${message}`)

// A mail catcher: the homes' mail setting points here (mail.odp.test:2525), so the lab sees the codes a home mails.
const mailbox = []
const codeIn = raw => {
  const flat = raw.replace(/=\r\n/g, '')
  const direct = /\b([A-Z0-9]{5}-[A-Z0-9]{5})\b/.exec(flat)
  if (direct) return direct[1]
  for (const block of raw.match(/[A-Za-z0-9+/=\r\n]{80,}/g) ?? []) {
    const decoded = /\b([A-Z0-9]{5}-[A-Z0-9]{5})\b/.exec(Buffer.from(block.replace(/\s/g, ''), 'base64').toString('utf8'))
    if (decoded) return decoded[1]
  }
  return null
}
function startMailCatcher() {
  const server = net.createServer(socket => {
    let mode = 'commands'
    let buffer = ''
    let to = []
    const send = line => socket.write(`${line}\r\n`)
    send('220 mail.odp.test ESMTP lab mail catcher')
    socket.on('error', () => {})
    socket.on('data', chunk => {
      buffer += chunk.toString('latin1')
      for (;;) {
        if (mode === 'data') {
          const end = buffer.indexOf('\r\n.\r\n')
          if (end < 0) return
          const raw = buffer.slice(0, end)
          buffer = buffer.slice(end + 5)
          mode = 'commands'
          mailbox.push({ to, code: codeIn(raw), at: Date.now() })
          send('250 queued')
          continue
        }
        const newline = buffer.indexOf('\r\n')
        if (newline < 0) return
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 2)
        const verb = line.slice(0, 4).toUpperCase()
        if (verb === 'MAIL') { to = []; send('250 ok') }
        else if (verb === 'RCPT') { to.push(line.toLowerCase()); send('250 ok') }
        else if (verb === 'DATA') { mode = 'data'; send('354 end with a single dot') }
        else if (verb === 'QUIT') { send('221 bye'); socket.end() }
        else send('250 ok')
      }
    })
  })
  listeners.push(server)
  return new Promise((resolve, reject) => server.once('error', reject).listen(2525, '0.0.0.0', resolve))
}

function diagnostics(url, response, data) {
  return `${new URL(url).pathname}: HTTP ${response.status} (${data?.error ?? 'unknown'}, ${data?.message ?? ''})`
}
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
  const responseText = await response.text()
  const data = responseText ? JSON.parse(responseText) : undefined
  assert(response.ok, diagnostics(url, response, data))
  return { data, headers: response.headers }
}
const xrpc = (base, method, query = {}) => `${base}/xrpc/${method}?${new URLSearchParams(query)}`
async function rpc(home, method, options, query) {
  return (await json(xrpc(home.pds, method, query), options)).data
}
async function waitFor(url) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) })
      if (response.ok) return
    } catch {}
    await delay(500)
  }
  throw new Error(`Service did not start: ${url}`)
}
async function until(description, check, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs
  let last
  while (Date.now() < end) {
    try { const value = await check(); if (value) return value } catch (error) { last = error }
    await delay(500)
  }
  throw new Error(`Timed out waiting for ${description}${last ? `: ${last.message}` : ''}`)
}
async function listen(server, port, host) {
  listeners.push(server)
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve))
}
// After home A is destroyed its name answers at once, like a refused connection. Without
// this the lab's four-thread DNS pool fills with lookups of the vanished container name.
const deadHosts = new Set()
// A power cut on the standby's machine: the moment `method` has succeeded on a home's own PDS, `kill` ends the
// operator command, which therefore never hears that it worked. See `operatorCut`.
let powerCut = null
async function forward(request, response, target, port) {
  // A destroyed home does not answer: the connection is dropped, as a real refused or reset connection is. An HTTP
  // answer (a 502 from this proxy) would read as "something is running there" to the standby's outage check.
  if (deadHosts.has(target)) return void request.socket.destroy()
  try {
    const headers = new Headers(request.headers)
    for (const name of ['host', 'connection', 'transfer-encoding', 'content-length', 'accept-encoding'])
      headers.delete(name)
    let body
    if (!['GET', 'HEAD'].includes(request.method)) {
      const parts = []
      for await (const part of request) parts.push(part)
      body = Buffer.concat(parts)
    }
    const upstream = await fetch(`http://${target}:${port}${request.url}`, {
      method: request.method, headers, body, redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
    })
    if (powerCut && upstream.ok && target === powerCut.upstream && request.url === `/xrpc/${powerCut.method}`) {
      powerCut.kill()
      powerCut = null
      return void request.socket.destroy()
    }
    const outputHeaders = new Headers(upstream.headers)
    for (const name of ['connection', 'transfer-encoding', 'content-length', 'content-encoding'])
      outputHeaders.delete(name)
    response.writeHead(upstream.status, Object.fromEntries(outputHeaders))
    response.end(Buffer.from(await upstream.arrayBuffer()))
  } catch (error) {
    if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'LabProxyError', message: error.cause?.message ?? error.message }))
  }
}

async function startRouting() {
  const tls = { key: fs.readFileSync('/demo-tls/key.pem'), cert: fs.readFileSync('/demo-tls/cert.pem') }
  await listen(https.createServer(tls, (request, response) => {
    const pds = homes.find(home => home.hostname === request.headers.host)
    if (pds) return forward(request, response, pds.upstream, 3000)
    const home = homes.find(item => request.headers.host === new URL(item.accounts).host)
    if (!home) return response.writeHead(404).end()
    // The only fixture: a signed-in fictional adult for the real admission adapter.
    if (request.method === 'POST' && request.url === '/demo/verify-adult') {
      const member = members.find(item =>
        request.headers.authorization === `Bearer ${item.consentToken}` &&
        request.headers['x-odp-partner-key'] === item.app.eligibilitySecret)
      if (!member) return response.writeHead(403).end('{}')
      return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        subject: member.handle, age: 30, emailConfirmed: true, adultConfirmed: true, consent: true,
      }))
    }
    // In production the web server sends /v1/standby to the standby service.
    if (request.url.startsWith('/v1/standby/')) return forward(request, response, '127.0.0.1', home.standbyPort)
    return forward(request, response, '127.0.0.1', home.port)
  }), 443, '0.0.0.0')
  for (const home of homes) {
    await listen(http.createServer((req, res) => forward(req, res, home.upstream, 3000)), home.pdsPort, '127.0.0.1')
  }
  await listen(http.createServer((req, res) => forward(req, res, 'plc', 3000)), 31410, '127.0.0.1')
}

function linkSdk(target, names) {
  fs.mkdirSync(path.join(target, 'node_modules', '@atproto'), { recursive: true })
  for (const name of names.filter(n => !n.startsWith('@did-plc'))) {
    fs.symlinkSync(fs.realpathSync(path.resolve(pdsPackage, '..', name)), path.join(target, 'node_modules', '@atproto', name), 'dir')
  }
  if (names.includes('@did-plc/lib')) {
    fs.mkdirSync(path.join(target, 'node_modules', '@did-plc'), { recursive: true })
    fs.symlinkSync(fs.realpathSync(path.resolve(pdsPackage, '..', '..', '@did-plc', 'lib')), path.join(target, 'node_modules', '@did-plc', 'lib'), 'dir')
  }
}
function installSources() {
  const copy = (from, to) => fs.cpSync(from, to, { recursive: true, filter: f => !f.split(path.sep).includes('node_modules') })
  copy('/code/deploy/authority-service', authoritySource)
  linkSdk(authoritySource, ['crypto', 'space'])
  copy('/code/deploy/standby-service', standbySource)
  linkSdk(standbySource, ['crypto', 'space', '@did-plc/lib'])
}

async function createAccount(home, name, password, inviteCode) {
  const recovery = await P256Keypair.create()
  const handle = `${name}.${home.hostname}`
  const session = await rpc(home, 'com.atproto.server.createAccount', { body: {
    handle, email: `${name}-${home.id}@example.test`, password, inviteCode, recoveryKey: recovery.did(),
  } })
  assert.match(session.did, /^did:plc:[a-z2-7]{24}$/)
  return { ...session, recovery }
}
async function newSpace(home, session, skey, policy) {
  return (await rpc(home, 'com.atproto.space.createSpace', {
    token: session.accessJwt, body: { spaceType: SPACE, skey, policy },
  })).space
}
async function startAuthority(home) {
  // The beta PDS does not advertise Spaces in describeServer; its Spaces methods answer a bad call by name.
  const spaces = await fetch(xrpc(home.pds, 'com.atproto.space.getRepo'))
  assert.equal(spaces.status, 400)
  assert.match(await spaces.text(), /Invalid com\.atproto\.space\.getRepo params/)
  const { code } = await rpc(home, 'com.atproto.server.createInviteCode', {
    headers: { authorization: `Basic ${Buffer.from(`admin:${home.admin}`).toString('base64')}` },
    body: { useCount: 1 },
  })
  const authority = await createAccount(home, 'authority', home.password, code)
  home.admission = await newSpace(home, authority, 'main', { $type: 'com.atproto.memberspace.policy' })
  const dir = path.join(scratch, home.id)
  fs.mkdirSync(dir)
  const dbPath = path.join(dir, 'admission.sqlite')
  const partners = Object.fromEntries(apps.map(app => [app.id, {
    name: app.name, type: 'http-adult', origin: app.origin, verifyUrl: `${home.accounts}/demo/verify-adult`,
    secret: app.eligibilitySecret,
    profilePublicJwk: { ...app.keys.publicKey.export({ format: 'jwk' }), kid: `${app.id}-demo` },
  }]))
  const partnersPath = path.join(dir, 'partners.json')
  fs.writeFileSync(partnersPath, JSON.stringify(partners), { mode: 0o600 })
  const authorityProcess = spawn('node', [path.join(authoritySource, 'server.mjs')], {
    cwd: authoritySource, stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env,
      ODP_ADMISSION_PORT: String(home.port),
      ODP_PDS_URL: `http://127.0.0.1:${home.pdsPort}`,
      ODP_PUBLIC_PDS_URL: home.pds,
      ODP_ACCOUNTS_ORIGIN: home.accounts,
      ODP_HOME_APP_ID: home.homeApp.id,
      ODP_SPACE_URI: home.admission,
      ODP_SPACE_AUTHORITY_DID: authority.did,
      ODP_SPACE_AUTHORITY_HANDLE: authority.handle,
      ODP_SPACE_AUTHORITY_PASSWORD: home.password,
      ODP_PARTNERS_FILE: partnersPath,
      ODP_ADMISSION_DB: dbPath,
      PDS_ADMIN_PASSWORD: home.admin,
      ODP_ALLOW_LOCAL_PLC: 'true',
      ODP_PLC_URL: PLC_LOCAL,
    },
  })
  children.push(authorityProcess)
  home.authorityProcess = authorityProcess
  await waitFor(`${home.accounts}/health`)
  const { data: registry } = await json(`${home.accounts}/v1/apps`)
  assert.deepEqual(registry.apps.map(app => app.clientId), apps.map(app => byHomeApp(home, app)))
  for (const app of apps) {
    const tokenPath = path.join(dir, `${app.id}.token`)
    const reg = spawnSync('node', [path.join(authoritySource, 'register-client.mjs'), app.id, dbPath, tokenPath])
    assert.equal(reg.status, 0, reg.stderr?.toString())
    home.feedTokens.set(app.id, fs.readFileSync(tokenPath, 'utf8').trim())
  }
}

// The standby service of a home. Production runs the same program under systemd.
function standbyEnv(home, { admin = false } = {}) {
  return {
    ...process.env,
    ODP_STANDBY_PORT: String(home.standbyPort),
    ODP_STANDBY_DATA: path.join(scratch, home.id, 'standby'),
    ODP_STANDBY_PDS_URL: `http://127.0.0.1:${home.pdsPort}`,
    ODP_STANDBY_PUBLIC_PDS_URL: home.pds,
    ODP_STANDBY_ACCOUNTS_ORIGIN: home.accounts,
    ODP_STANDBY_PLC_URL: PLC_LOCAL,
    // Only the operator command gets the PDS admin password; the running service never has it.
    ...(admin ? { PDS_ADMIN_PASSWORD: home.admin } : {}),
    ODP_HOME_NAME: home.name,
    ODP_STANDBY_KEY_SECRET: home.keySecret,
    ODP_STANDBY_POLL_SECONDS: '2',
    // The lab's outage is minutes old at most: no waiting for the 30 minutes a real home needs, and short pauses between probes.
    ODP_STANDBY_MIN_PRIMARY_DOWN_MINUTES: '0',
    ODP_STANDBY_PROBE_GAP_SECONDS: '1',
    ODP_STANDBY_MEMBER_EMAIL_DOMAIN: 'example.test',
    ODP_ALLOW_LOCAL_PLC: 'true',
  }
}
async function startStandby(home) {
  home.keySecret = randomBytes(32).toString('base64url')
  home.standbyData = path.join(scratch, home.id, 'standby')
  const tokenPath = path.join(scratch, home.id, 'standby-cherishly.token')
  const registration = spawnSync('node', [path.join(standbySource, 'register-app.mjs'), cherishly.id, home.standbyData, tokenPath], { env: standbyEnv(home) })
  assert.equal(registration.status, 0, registration.stderr?.toString())
  home.standbyToken = fs.readFileSync(tokenPath, 'utf8').trim()
  children.push(spawn('node', [path.join(standbySource, 'server.mjs')], {
    cwd: standbySource, stdio: ['ignore', 'inherit', 'inherit'], env: standbyEnv(home),
  }))
  await waitFor(`${home.accounts}/v1/standby/health`)
  home.svc = { url: home.accounts, token: home.standbyToken }
}
// Async on purpose: the lab's own proxy runs in this process and the command needs it.
const operator = (home, ...args) => new Promise(resolve => {
  const child = spawn('node', [path.join(standbySource, 'takeover-cli.mjs'), ...args], { env: standbyEnv(home, { admin: true }) })
  if (powerCut) powerCut.kill = () => child.kill('SIGKILL')
  let stdout = '', stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr }))
})
async function operatorCut(home, method, ...args) {
  powerCut = { upstream: home.upstream, method }
  const result = await operator(home, ...args)
  assert.equal(result.signal, 'SIGKILL', `the command was not cut off after ${method}: ${result.stderr}`)
  return result
}
const copyDir = (home, did) => path.join(home.standbyData, 'copies', createHash('sha256').update(did).digest('hex').slice(0, 32))

async function admissionRequest(member, route, body) {
  return (await json(`${member.home.accounts}${route}`, {
    token: member.consentToken, headers: { 'x-odp-client': member.app.id }, body,
  })).data
}
async function delegation(home, session) {
  return (await rpc(home, 'com.atproto.space.getDelegationToken', { token: session.accessJwt }, { space: home.admission })).token
}
const policy = (home, allowedApps, extraClients = []) => ({
  $type: 'com.atproto.memberspace.policy',
  publicRead: true,
  publicWrite: false,
  allowedApps: [...allowedApps.map(app => byHomeApp(home, app)), ...extraClients],
})
async function setPolicy(member) {
  await rpc(member.home, 'com.atproto.space.updateSpace', { token: member.session.accessJwt, body: {
    space: member.space, policy: policy(member.home, apps, [...member.standbyClients]),
  } })
}
const recordKey = (member, collection, key, space = member.space) => ({ space, repo: member.session.did, collection, rkey: key })
async function writeRecord(member, session, collection, key, record, home = member.home, space = member.space) {
  return rpc(home, 'com.atproto.space.putRecord', { token: session.accessJwt, body: {
    ...recordKey(member, collection, key, space), validate: false, record,
  } })
}
// The member's chats: a Space of their own. Only a backup the member chose is named in its policy.
const chatPolicy = member => ({
  $type: 'com.atproto.memberspace.policy', publicRead: member.standbyClients.size > 0, publicWrite: false, allowedApps: [...member.standbyClients],
})
const chatText = (member, index) => `Fictional chat line ${index} of ${member.label}`
async function createChats(member, count) {
  const home = member.home
  member.chatSpace = (await rpc(home, 'com.atproto.space.createSpace', { token: member.session.accessJwt, body: { spaceType: CHAT_SPACE, skey: 'chats', policy: chatPolicy(member) } })).space
  assert.equal(member.chatSpace, `at:space/${member.session.did}/${CHAT_SPACE}/chats`)
  await writeRecord(member, member.session, CHAT, 'c1', { id: 'c1', app: 'cherishly', startedAt: '2026-12-01T10:00:00Z', ended: false, note: 'Fictional private note' }, home, member.chatSpace)
  for (let index = 0; index < count; index += 10) {
    await Promise.all(Array.from({ length: Math.min(10, count - index) }, (_, i) => index + i).map(n =>
      writeRecord(member, member.session, CHAT_MESSAGE, `m${String(n).padStart(5, '0')}`, { chat: 'c1', mine: n % 2 === 0, text: chatText(member, n), at: `2026-12-01T10:${String(n % 60).padStart(2, '0')}:00Z` }, home, member.chatSpace)))
  }
}
const setChatPolicy = member => rpc(member.home, 'com.atproto.space.updateSpace', { token: member.session.accessJwt, body: { space: member.chatSpace, policy: chatPolicy(member) } })
async function uploadBlob(home, session, mime, bytes) {
  const response = await fetch(xrpc(home.pds, 'com.atproto.repo.uploadBlob'), {
    method: 'POST', headers: { authorization: `Bearer ${session.accessJwt}`, 'content-type': mime },
    body: bytes, signal: AbortSignal.timeout(20_000),
  })
  assert(response.ok, 'Fictional media upload failed')
  return (await response.json()).blob
}
async function createMember(member) {
  const home = member.home
  const { inviteCode } = await admissionRequest(member, '/v1/invites', {})
  member.session = await createAccount(home, member.handle, member.password, inviteCode)
  member.recovery = member.session.recovery
  await admissionRequest(member, '/v1/admit', { delegationToken: await delegation(home, member.session) })
  member.space = await newSpace(home, member.session, 'profile', policy(home, apps))
  assert.equal(member.space, `at:space/${member.session.did}/${SPACE}/profile`)
  const photo = await uploadBlob(home, member.session, 'image/png', png)
  const video = await uploadBlob(home, member.session, 'video/mp4', mp4)
  member.profile = {
    $type: PROFILE, kind: 'single', displayName: member.label, example: true, about: member.about,
    people: [{ name: member.label }], images: [{ image: photo, kind: 'photo', alt: 'Fictional demo image' }],
    videos: [{ video, poster: photo, durationMs: 3000, alt: 'A moving test pattern with no people.' }],
  }
  member.listing = {
    $type: LISTING, profile: `${member.space}/${member.session.did}/${PROFILE}/self`,
    headline: member.about, status: 'on', timing: { kind: 'open' }, example: true,
  }
  await writeRecord(member, member.session, PROFILE, 'self', member.profile)
  await writeRecord(member, member.session, LISTING, LISTING_KEY, member.listing)
  await admissionRequest(member, '/v1/profile-directory', {
    mode: 'selected', appIds: apps.filter(app => app !== member.app).map(app => app.id),
    delegationToken: await delegation(home, member.session),
  })
  member.did = member.session.did
  if (member.chatMessages) await createChats(member, member.chatMessages)
}
async function ownerRecords(member, home = member.home, session = member.session, space = member.space) {
  const out = []
  let cursor
  do {
    const page = await rpc(home, 'com.atproto.space.listRecords', { token: session.accessJwt }, {
      space, repo: member.did, limit: '100', ...(cursor ? { cursor } : {}),
    })
    out.push(...page.records)
    cursor = page.cursor
  } while (cursor)
  return out
}

// Test apps read a profile from whichever home the identity points at right now.
function attestation(app, issuer, ownerDid) {
  const now = Math.floor(Date.now() / 1000)
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const input = `${encode({ typ: CLIENT_ATTESTATION_TYP, alg: 'ES256', kid: `${app.id}-demo` })}.${
    encode({ iss: issuer, sub: issuer, aud: spaceHostAud(ownerDid), iat: now, exp: now + 60, jti: randomUUID() })}`
  return `${input}.${sign('sha256', Buffer.from(input), { key: app.keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
}
async function readFromCurrentHome(app, member) {
  const { data: document } = await json(`http://plc:3000/${member.did}`)
  const service = document.service.find(item => item.id.endsWith('#atproto_pds'))
  const home = homes.find(item => item.pds === service.serviceEndpoint)
  assert(home, `Unknown home ${service.serviceEndpoint}`)
  const keypair = await P256Keypair.create()
  const grant = await rpc(home, 'com.atproto.space.authorizeSpaceSync', { body: {
    space: member.space, credentialKey: keypair.did(), clientAttestation: attestation(app, byHomeApp(home, app), member.did),
  } })
  const headers = async () => (await createSpaceSigHeaders({
    authorization: `Atproto-Space-Credential ${grant.credential}`, audience: member.did, keypair,
  })).headers
  const kem = `did:key:${document.verificationMethod.find(item => item.id.endsWith('#atproto_kem')).publicKeyMultibase}`
  const getRecord = async (collection, rkey) => {
    const mac = await encapsulate(kem)
    const { data, headers: returned } = await json(xrpc(home.pds, 'com.atproto.space.getRecord', {
      space: member.space, repo: member.did, collection, rkey,
    }), { headers: { ...(await headers()), 'accept-signature': formatMacRequest(RECORD_MAC_PROFILE, mac.keyShare) } })
    await verifyRecord({ ...data, value: jsonToLex(data.value) }, { ...mac, headers: returned, uri: `${member.space}/${member.did}/${collection}/${rkey}` })
    return data.value
  }
  const profile = await getRecord(PROFILE, 'self')
  const listing = await getRecord(LISTING, LISTING_KEY)
  const blob = async cid => {
    const response = await fetch(xrpc(home.pds, 'com.atproto.space.getBlob', { space: member.space, repo: member.did, cid }),
      { headers: await headers(), signal: AbortSignal.timeout(20_000) })
    assert(response.ok, `Authorized media read failed for ${cid}`)
    return Buffer.from(await response.arrayBuffer())
  }
  assert.deepEqual(await blob(profile.images[0].image.ref.$link), png)
  if (member.lostVideo) assert.equal(profile.videos, undefined)
  else assert.deepEqual(await blob(profile.videos[0].video.ref.$link), mp4)
  return { home, profile, listing }
}

const sdk = {}
async function enroll(member, standby, { replace = [] } = {}) {
  const { beginEnrollment, addStandbyKey, completeEnrollment, newDeliveryKey } = sdk
  const deliveryKey = newDeliveryKey()
  member.delivery.set(standby.id, deliveryKey)
  const begun = await beginEnrollment(standby.svc, {
    did: member.did, recoveryKey: member.recovery.did(), deliveryPublicJwk: deliveryKey.publicJwk,
    sharedAppIds: apps.map(app => app.id),
    // River's app sends her email (the one her account has on home A); the others behave like an older app that sends none.
    ...(member.giveEmail ? { memberEmail: `${member.handle}-${member.home.id}@example.test` } : {}),
  })
  await addStandbyKey({ plcUrl: PLC_LOCAL, did: member.did, recoveryKeypair: member.recovery, standbyKey: begun.rotationKey, replace })
  member.standbyClients.add(begun.standbyClientId)
  member.standbyKeys = { ...member.standbyKeys, [standby.id]: begun.rotationKey }
  await setPolicy(member)
  if (member.chatSpace) await setChatPolicy(member)
  return { begun, status: await completeEnrollment(standby.svc, member.did) }
}
const rotationKeys = async did => (await json(`http://plc:3000/${did}/data`)).data.rotationKeys

try {
  for (const home of homes) assert(home.admin, 'Use the isolated lab launcher')
  await startRouting()
  await startMailCatcher()
  installSources()
  await waitFor('http://plc:3000/_health')
  await Promise.all(homes.map(home => waitFor(`${home.pds}/xrpc/_health`)))
  await Promise.all(homes.map(startAuthority))
  await startStandby(homeB)
  await startStandby(homeC)
  Object.assign(sdk, await import(pathToFileURL(path.join(standbySource, 'app-client.mjs')).href))
  const { enrollmentStatus, syncNow, putSealed, newDeliveryKey, removeKey, removeEnrollment, verifyDeletionReceipt,
    fetchTakeover, acknowledgeTakeover, contentDigest, standbyCall, open } = sdk

  step('1. Three fictional members join home A through the app flow')
  for (const member of members) await createMember(member)
  pass('three fictional members exist on home A with a profile, listing, photo and video')
  const originalRecords = await ownerRecords(river)
  assert.equal(originalRecords.length, 2)
  assert.equal((await ownerRecords(river, river.home, river.session, river.chatSpace)).length, 231)
  pass('River has a chat Space of her own with 231 records (one chat, 230 messages: more than two pages); Rowan has a small one; Ash has none')

  step('2. Enrollment: the app enrols River with home B using her recovery key')
  const intimateKey = newDeliveryKey()
  const intimate = JSON.stringify({ tags: ['fictional-tag-one', 'fictional-tag-two'], visibility: 'matches' })
  const enrolled = await enroll(river, homeB)
  assert.equal(enrolled.status.status, 'active')
  const keys = await rotationKeys(river.did)
  assert.equal(keys.indexOf(river.recovery.did()), 0, 'the member recovery key keeps first rank')
  assert(keys.indexOf(enrolled.begun.rotationKey) > keys.indexOf(river.recovery.did()), 'the standby key ranks below it')
  pass(`standby rotation key sits at rank ${keys.indexOf(enrolled.begun.rotationKey) + 1} of ${keys.length}, below the member key`)
  assert.equal(enrolled.status.copy.records, 2)
  assert.equal(enrolled.status.copy.blobs, 2)
  assert.equal(enrolled.status.copy.digest, contentDigest(originalRecords.map(({ collection, rkey, value }) => ({ collection, rkey, value }))))
  pass('the first copy holds 2 records and 2 blobs (photo and video) and matches the member\'s own digest')
  const chatCopyOf = records => contentDigest(records.map(({ collection, rkey, value }) => ({ collection, rkey, value })))
  const riverChats = await ownerRecords(river, river.home, river.session, river.chatSpace)
  assert.deepEqual([enrolled.status.chat.state, enrolled.status.chat.records], ['ok', 231])
  assert.equal(enrolled.status.chat.digest, chatCopyOf(riverChats))
  assert.equal(enrolled.status.memberEmail, true)
  pass('the first copy also holds River\'s whole chat Space (231 records, same digest as her own listing), counted in the status')
  const statusText = JSON.stringify(enrolled.status)
  assert(!statusText.includes('river-a@example.test') && !statusText.includes('Fictional chat line') && !statusText.includes('Fictional private note'))
  const standbyFiles = fs.readdirSync(homeB.standbyData, { recursive: true }).join('\n')
  assert(!standbyFiles.includes('Fictional chat') && !standbyFiles.includes('river-a'))
  for (const name of fs.readdirSync(homeB.standbyData).filter(file => file.startsWith('standby.sqlite'))) {
    assert(!fs.readFileSync(path.join(homeB.standbyData, name)).includes('river-a@example.test'), `${name} must not hold the email in the clear`)
  }
  assert(fs.existsSync(path.join(copyDir(homeB, river.did), 'chats', 'records.json')))
  pass('the status shows neither her email nor any chat text; the standby\'s database does not hold her email in readable form; no file name carries either')
  await putSealed(homeB.svc, river.did, 'intimate', intimateKey.publicJwk, intimate)
  pass('the intimate record is stored sealed to a key only the app holds')
  const sealedPeek = fs.readFileSync(path.join(copyDir(homeB, river.did), 'sealed', 'intimate.json'), 'utf8')
  assert(!sealedPeek.includes('fictional-tag-one'))
  const blobFiles = fs.readdirSync(path.join(copyDir(homeB, river.did), 'blobs'))
  assert.equal(blobFiles.length, 2)
  assert(fs.existsSync(path.join(copyDir(homeB, river.did), 'space.star')), 'the standby also keeps the Space archive (taken with a commit MAC request)')
  assert(fs.readFileSync(path.join(copyDir(homeB, river.did), 'blobs', river.profile.videos[0].video.ref.$link)).equals(mp4))
  pass('the standby disk holds the exact video bytes and no readable intimate data')

  step('3. Live copy: an edit made on the primary reaches the standby without a nightly job')
  const before = (await enrollmentStatus(homeB.svc, river.did)).lastSyncedAt
  const edited = { ...river.profile, about: 'A longer walk after sunset.' }
  await writeRecord(river, river.session, PROFILE, 'self', edited)
  river.profile = edited
  const expected = contentDigest((await ownerRecords(river)).map(({ collection, rkey, value }) => ({ collection, rkey, value })))
  const synced = await until('the standby to pick up the edit', async () => {
    const status = await enrollmentStatus(homeB.svc, river.did)
    return status.copy.digest === expected && status.lastSyncedAt > before ? status : null
  }, 20_000)
  pass(`the edit reached the standby within the polling interval (last synced ${new Date(synced.lastSyncedAt).toISOString()})`)
  await writeRecord(river, river.session, LISTING, LISTING_KEY, { ...river.listing, headline: 'Walks and quiet cafes.' })
  river.listing = { ...river.listing, headline: 'Walks and quiet cafes.' }
  const pushed = await syncNow(homeB.svc, river.did)
  assert.equal(pushed.copy.digest, contentDigest((await ownerRecords(river)).map(({ collection, rkey, value }) => ({ collection, rkey, value }))))
  pass('the app can also ask for an immediate sync after its own write')
  await writeRecord(river, river.session, CHAT_MESSAGE, 'm00230', { chat: 'c1', mine: false, text: chatText(river, 230), at: '2026-12-01T11:00:00Z' }, river.home, river.chatSpace)
  const withNewMessage = await until('the standby to copy the new message', async () => {
    const status = await enrollmentStatus(homeB.svc, river.did)
    return status.chat.records === 232 ? status : null
  }, 20_000)
  assert.equal(withNewMessage.chat.digest, chatCopyOf(await ownerRecords(river, river.home, river.session, river.chatSpace)))
  pass('a new chat message reached the standby within the polling interval (232 records, same digest)')
  const ahead = await enrollmentStatus(homeB.svc, river.did)
  assert(ahead.lastSyncedAt && ahead.primary.reachable && ahead.keyInPlc === true)
  pass('status tells the app the last sync time, the primary home health and that the key is still on the PLC entry')

  // An archive from another revision than the records (here: one taken while an extra record existed) must not leave
  // that record behind after a takeover. Keep such an archive aside and put it back just before the takeover.
  const extraKey = 'com.example.fictionalnote'
  await writeRecord(river, river.session, extraKey, 'extra', { $type: extraKey, text: 'A record that is deleted again before the takeover.' })
  await syncNow(homeB.svc, river.did)
  const staleArchive = fs.readFileSync(path.join(copyDir(homeB, river.did), 'space.star'))
  await rpc(river.home, 'com.atproto.space.deleteRecord', { token: river.session.accessJwt, body: { ...recordKey(river, extraKey, 'extra') } })
  const afterDelete = await syncNow(homeB.svc, river.did)
  assert.equal(afterDelete.copy.records, 2)
  assert(!fs.readFileSync(path.join(copyDir(homeB, river.did), 'space.star')).equals(staleArchive), 'a new sync replaces the archive')
  pass('every sync replaces the Space archive together with the records (an archive is never carried over)')

  step('4. Takeover is refused while the primary home is alive')
  const refused = await operator(homeB, 'run', river.did)
  assert.notEqual(refused.status, 0)
  assert.match(refused.stderr, /health check/)
  pass('the operator command refuses to take over while home A answers')

  step('5. Opt-out: Rowan is enrolled, then removed with proof')
  const rowanEnrolled = await enroll(rowan, homeB)
  assert.equal(rowanEnrolled.status.copy.records, 2)
  assert.deepEqual([rowanEnrolled.status.chat.state, rowanEnrolled.status.chat.records, rowanEnrolled.status.memberEmail], ['ok', 4, false])
  await assert.rejects(() => removeEnrollment(homeB.svc, rowan.did), /KeyStillInPlc|rotation key/)
  pass('removal is refused while the standby key is still on the PLC entry')
  await removeKey({ plcUrl: PLC_LOCAL, did: rowan.did, recoveryKeypair: rowan.recovery, key: rowanEnrolled.begun.rotationKey })
  await assert.rejects(() => removeEnrollment(homeB.svc, rowan.did), /Space policy/)
  pass('removal is refused while the standby can still read the Space')
  rowan.standbyClients.clear()
  await setPolicy(rowan)
  await assert.rejects(() => removeEnrollment(homeB.svc, rowan.did), /chat Space policy/)
  pass('removal is also refused while the standby can still read the chat Space')
  await setChatPolicy(rowan)
  const rowanDir = copyDir(homeB, rowan.did)
  assert(fs.existsSync(rowanDir))
  const proof = await removeEnrollment(homeB.svc, rowan.did)
  await verifyDeletionReceipt(proof, { standbyClientId: rowanEnrolled.begun.standbyClientId, did: rowan.did, standbyPds: homeB.pds })
  await assert.rejects(() => verifyDeletionReceipt(proof, { standbyClientId: rowanEnrolled.begun.standbyClientId, did: river.did }), /different identity/)
  assert.equal(proof.receipt.deleted.records, 2)
  assert.equal(proof.receipt.deleted.blobs, 2)
  assert.equal(proof.receipt.deleted.chatRecords, 4)
  assert(!fs.existsSync(rowanDir), 'the copy directory is gone')
  assert(!(await rotationKeys(rowan.did)).includes(rowanEnrolled.begun.rotationKey))
  await assert.rejects(() => enrollmentStatus(homeB.svc, rowan.did), /NotEnrolled|No enrollment/)
  pass('opt-out: key off the PLC entry, reader access removed, copy deleted (2 records, 2 blobs), signed receipt verified')
  const readsOwn = await readFromCurrentHome(cityWalks, rowan)
  assert.equal(readsOwn.home, homeA)
  pass('Rowan\'s profile is unaffected: other apps still read it from home A')

  step('6. Switching: Ash moves from standby B to standby C')
  const ashB = await enroll(ash, homeB)
  assert.equal(ashB.status.status, 'active')
  assert.deepEqual([ashB.status.chat.state, ashB.status.chat.records, ashB.status.memberEmail], ['none', 0, false])
  pass('Ash has no chat Space and sent no email: her enrolment works as before (chat state "none")')
  // Drill: a misbehaving standby uses its key. The member's key ranks above it, so the
  // app sees the operation and overrides it inside PLC's 72-hour window.
  const { keypairFromHex, updatePlc } = await import(pathToFileURL(path.join(standbySource, 'plc.mjs')).href)
  const { unwrapSecret } = await import(pathToFileURL(path.join(standbySource, 'common.mjs')).href)
  const stored = new DatabaseSync(path.join(homeB.standbyData, 'standby.sqlite'), { readOnly: true })
    .prepare('SELECT rotation_key FROM enrollments WHERE did=?').get(ash.did)
  const rogue = await keypairFromHex(unwrapSecret(homeB.keySecret, stored.rotation_key))
  const goodKeys = await rotationKeys(ash.did)
  await updatePlc(PLC_LOCAL, ash.did, rogue, data => ({ ...data, rotationKeys: [rogue.did()] }))
  assert.deepEqual(await rotationKeys(ash.did), [rogue.did()])
  const seenOps = await sdk.standbyOperations({ plcUrl: PLC_LOCAL, did: ash.did, standbyKey: ashB.begun.rotationKey })
  assert.equal(seenOps.length, 1)
  await sdk.overrideFrom({ plcUrl: PLC_LOCAL, did: ash.did, recoveryKeypair: ash.recovery, unwantedCid: seenOps[0].cid })
  assert.deepEqual(await rotationKeys(ash.did), goodKeys)
  const auditAfter = await json(`http://plc:3000/${ash.did}/log/audit`)
  assert(auditAfter.data.some(entry => entry.cid === seenOps[0].cid && entry.nullified))
  pass('drill: an unwanted standby operation was detected in the PLC log and overridden with the member key')
  const ashC = await enroll(ash, homeC, { replace: [ashB.begun.rotationKey] })
  ash.standbyClients.delete(ashB.begun.standbyClientId)
  await setPolicy(ash)
  const ashKeys = await rotationKeys(ash.did)
  assert(ashKeys.includes(ashC.begun.rotationKey) && !ashKeys.includes(ashB.begun.rotationKey))
  const ashReceipt = await removeEnrollment(homeB.svc, ash.did)
  await verifyDeletionReceipt(ashReceipt, { standbyClientId: ashB.begun.standbyClientId, did: ash.did, standbyPds: homeB.pds })
  assert(!fs.existsSync(copyDir(homeB, ash.did)))
  assert.equal((await enrollmentStatus(homeC.svc, ash.did)).copy.records, 2)
  await putSealed(homeC.svc, ash.did, 'intimate', intimateKey.publicJwk, intimate)
  pass('switch: standby C holds a full copy, standby B\'s key and copy are gone with a receipt')

  const riverChatsBefore = await ownerRecords(river, river.home, river.session, river.chatSpace)
  assert.equal(riverChatsBefore.length, 232)

  step('7. Home A is destroyed for good')
  fs.writeFileSync('/ctl/destroy-pds-a', 'now')
  await until('the launcher to destroy home A', () => fs.existsSync('/ctl/pds-a-destroyed'), 60_000)
  deadHosts.add('pds-a')
  homeA.authorityProcess.kill()
  await assert.rejects(() => fetch(`${homeA.pds}/xrpc/_health`, { signal: AbortSignal.timeout(3000) }).then(async r => { if (!r.ok) throw new Error(`status ${r.status}`) }))
  pass('home A and its data are gone; its health check no longer answers')

  step('8. Takeover on standby B (operator command)')
  await until('the standby to notice the outage', async () => (await enrollmentStatus(homeB.svc, river.did)).primary.reachable === false, 20_000)
  const down = await enrollmentStatus(homeB.svc, river.did)
  assert(down.primary.unreachableSince)
  pass('status now tells the app that the primary has been unreachable since a given time')
  const plan = await operator(homeB, 'plan', river.did)
  assert.equal(plan.status, 0, plan.stderr)
  console.log(plan.stdout.trim())
  fs.writeFileSync(path.join(copyDir(homeB, river.did), 'space.star'), staleArchive)
  // The power goes off three times, each time right after home B has done something and before the command knows it:
  // once when the account is made, and once after each of the two Spaces. Her sharing list changes in between, so the
  // profile Space of the second run has a policy that is no longer the right one.
  const listed = async home => (await operator(home, 'list')).stdout.trim()
  await sdk.setSharedApps(homeB.svc, river.did, [cherishly.id, cityWalks.id])
  await operatorCut(homeB, 'com.atproto.server.createAccount', 'run', river.did)
  assert.match(await listed(homeB), new RegExp(`^${river.did} status=takeover-running .* step=temp-key( |$)`))
  await operatorCut(homeB, 'com.atproto.space.createSpace', 'run', river.did)
  assert.match(await listed(homeB), new RegExp(`^${river.did} status=takeover-running .* step=activated( |$)`))
  await sdk.setSharedApps(homeB.svc, river.did, apps.map(app => app.id))
  const profileRun = await operatorCut(homeB, 'com.atproto.space.createSpace', 'run', river.did)
  assert.match(profileRun.stdout, /another policy; setting the intended one first/)
  assert.match(profileRun.stdout, /^Space archive imported$/m)
  assert.match(profileRun.stdout, /fictionalnote\/extra is not in the standby copy; removing it/)
  assert.match(await listed(homeB), new RegExp(`^${river.did} status=takeover-running .* step=restored( |$)`))
  pass('the takeover for River was killed right after home B had made her account, her profile Space and her chat Space, and went on each time with the next run; the Space of the earlier run got the changed sharing list before any record went in')
  const took = await operator(homeB, 'run', river.did)
  console.log(took.stdout.trim().split('\n').slice(0, 6).join('\n'))
  assert.equal(took.status, 0, took.stderr)
  assert.match(took.stdout, /^Chat Space archive imported$/m)
  assert.match(took.stdout, /"imported": true/)
  assert.match(took.stdout, /"removed": 1/)
  assert.match(took.stdout, /"chats": \{\s*"restored": true,\s*"records": 232,\s*"imported": true/)
  assert.match(took.stdout, /"memberEmail": "used"/)
  assert(!took.stdout.includes('river-a@example.test') && !took.stdout.includes('Fictional chat line'), 'the operator output names neither the email nor chat text')
  // Ash's takeover stops right after her account was made, and is undone. Then it starts again from nothing.
  const signingKey = async did => (await json(`http://plc:3000/${did}/data`)).data.verificationMethods.atproto
  const adminOf = home => ({ authorization: `Basic ${Buffer.from(`admin:${home.admin}`).toString('base64')}` })
  const ashSigningKey = await signingKey(ash.did)
  await operatorCut(homeC, 'com.atproto.server.createAccount', 'run', ash.did)
  assert.notEqual(await signingKey(ash.did), ashSigningKey)
  assert.equal((await rpc(homeC, 'com.atproto.admin.getAccountInfo', { headers: adminOf(homeC) }, { did: ash.did })).did, ash.did)
  const aborted = await operator(homeC, 'abort', ash.did)
  assert.equal(aborted.status, 0, aborted.stderr)
  const undone = JSON.parse(aborted.stdout)
  assert.deepEqual([undone.aborted, undone.signingKeyRestored, undone.account], [true, true, 'deleted'])
  assert.equal(await signingKey(ash.did), ashSigningKey)
  await assert.rejects(() => rpc(homeC, 'com.atproto.admin.getAccountInfo', { headers: adminOf(homeC) }, { did: ash.did }), /NotFound/)
  assert.equal((await enrollmentStatus(homeC.svc, ash.did)).status, 'active')
  pass('an unfinished takeover for Ash on home C was undone: her identity has its old signing key again, the half-made account is gone, and the enrolment is active')
  // Ash's standby has no archive (as if the host had refused to give one): her takeover must still restore every record.
  fs.rmSync(path.join(copyDir(homeC, ash.did), 'space.star'), { force: true })
  // One file of the copy goes bad on the disk, and the home it could be fetched from again is gone.
  const lost = ash.profile.videos[0].video.ref.$link
  fs.writeFileSync(path.join(copyDir(homeC, ash.did), 'blobs', lost), mp4.subarray(1))
  const stopped = await operator(homeC, 'run', ash.did)
  assert.equal(stopped.status, 1, stopped.stdout)
  assert(stopped.stderr.includes('is damaged') && stopped.stderr.includes(`run ${ash.did} --skip-media ${lost}`), stopped.stderr)
  assert.equal(await signingKey(ash.did), ashSigningKey)
  pass('a damaged video in Ash\'s copy stopped the takeover before anything changed outside the standby, and the message named the file and the command to go on without it')
  const planAsh = await operator(homeC, 'run', ash.did, '--skip-media', lost)
  assert.equal(planAsh.status, 0, planAsh.stderr)
  assert.match(planAsh.stdout, /"imported": false/)
  assert.match(planAsh.stdout, /"removed": 0/)
  assert.match(planAsh.stdout, /"records": 2/)
  assert.match(planAsh.stdout, /"memberEmail": "none"/)
  assert.match(planAsh.stdout, /"restored": false/)
  assert.match(planAsh.stdout, new RegExp(`"skippedMedia": \\[\\s*\\{\\s*"cid": "${lost}"`))
  ash.lostVideo = true
  pass('takeover ran on B for River (the Space archive imported in one step; an old archive that held one extra record had it removed again) and on C for Ash (no archive: every record written one by one)')

  step('9. After the takeover')
  const afterKeys = await rotationKeys(river.did)
  assert.deepEqual(afterKeys.slice(0, keys.length), keys, 'the existing rotation keys keep their order')
  assert.equal(afterKeys.length, keys.length + 1, 'only the new home own key was added, last')
  const { data: doc } = await json(`http://plc:3000/${river.did}`)
  assert.equal(doc.service.find(s => s.id.endsWith('#atproto_pds')).serviceEndpoint, homeB.pds)
  assert(doc.alsoKnownAs[0].endsWith(homeB.hostname))
  pass(`the PLC entry now names home B (${doc.alsoKnownAs[0]}), the member key still ranks first and only the new home's own key was added`)
  for (const app of apps) {
    const seen = await readFromCurrentHome(app, river)
    assert.equal(seen.home, homeB)
    assert.equal(seen.profile.about, 'A longer walk after sunset.')
    assert.equal(seen.listing.headline, 'Walks and quiet cafes.')
  }
  pass('all three test apps read River\'s profile, listing, photo and video from home B, with the latest edit')

  const result = await fetchTakeover(homeB.svc, river.did, river.delivery.get('b').privateJwk, { intimate: intimateKey.privateJwk })
  assert.equal(result.credentials.did, river.did)
  assert.equal(result.sealed.intimate.toString(), intimate)
  pass('the enrolling app received the new credentials sealed to its key, and its sealed intimate record opens')
  const session = await rpc(homeB, 'com.atproto.server.createSession', { body: { identifier: result.credentials.handle, password: result.credentials.password } })
  river.session = session
  const afterEdit = { ...river.profile, about: 'Back on a bench by the water.' }
  await writeRecord(river, session, PROFILE, 'self', afterEdit, homeB)
  river.profile = afterEdit
  for (const app of apps) assert.equal((await readFromCurrentHome(app, river)).profile.about, afterEdit.about)
  pass('the enrolling app signs in at home B, edits the profile, and all apps read the edit')

  river.home = homeB
  await admissionRequest(river, '/v1/invites', {})
  await admissionRequest(river, '/v1/admit', { delegationToken: await delegation(homeB, river.session) })
  await admissionRequest(river, '/v1/profile-directory', {
    mode: 'selected', appIds: [cityWalks.id, worldHangouts.id], delegationToken: await delegation(homeB, river.session),
  })
  for (const app of [cityWalks, worldHangouts]) {
    const { data: page } = await json(`${homeB.accounts}/v1/profile-directory?after=0`, { token: homeB.feedTokens.get(app.id) })
    assert(page.events.some(item => item.did === river.did && !item.removed), `${app.name} must find River in home B's directory`)
  }
  pass('the app republished River in the new home directory, and the other apps find her there')
  await removeKey({ plcUrl: PLC_LOCAL, did: river.did, recoveryKeypair: river.recovery, key: (await rotationKeys(river.did)).find(k => k !== river.recovery.did() && k !== enrolled.begun.rotationKey) })
  const clean = await rotationKeys(river.did)
  assert(clean.includes(river.recovery.did()))
  pass('the app removed the dead home\'s PLC key with the member\'s recovery key')
  const ack = await acknowledgeTakeover(homeB.svc, river.did)
  assert(ack.acknowledged && !fs.existsSync(copyDir(homeB, river.did)))
  pass('after the app confirmed, the standby deleted its working copy')

  const ashResult = await fetchTakeover(homeC.svc, ash.did, ash.delivery.get('c').privateJwk, { intimate: intimateKey.privateJwk })
  for (const app of apps) assert.equal((await readFromCurrentHome(app, ash)).home, homeC)
  assert.equal(ashResult.sealed.intimate.toString(), intimate)
  pass('Ash, who had switched to C, is served by home C after the same takeover, with everything but the damaged video')

  step('10. The reader protocol on the beta (docs/STANDBY-HOME.md, open points 1, 3 and 4)')
  const { data: ashDoc } = await json(`http://plc:3000/${ash.did}`)
  const ashKem = `did:key:${ashDoc.verificationMethod.find(item => item.id.endsWith('#atproto_kem')).publicKeyMultibase}`
  const ashReader = await P256Keypair.create()
  const ashGrant = await rpc(homeC, 'com.atproto.space.authorizeSpaceSync', { body: {
    space: ash.space, credentialKey: ashReader.did(), clientAttestation: attestation(worldHangouts, byHomeApp(homeC, worldHangouts), ash.did),
  } })
  const ashHeaders = async () => (await createSpaceSigHeaders({ authorization: `Atproto-Space-Credential ${ashGrant.credential}`, audience: ash.did, keypair: ashReader })).headers
  const readerCall = async (method, query, mac) => {
    const extra = {}
    if (mac) extra['accept-signature'] = formatMacRequest(mac, (await encapsulate(ashKem)).keyShare)
    const response = await fetch(xrpc(homeC.pds, method, { space: ash.space, repo: ash.did, ...query }), { headers: { ...(await ashHeaders()), ...extra }, signal: AbortSignal.timeout(20_000) })
    return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()), type: response.headers.get('content-type') }
  }
  for (const [method, query, mac] of [
    ['com.atproto.space.getRecord', { collection: PROFILE, rkey: 'self' }, RECORD_MAC_PROFILE],
    ['com.atproto.space.getLatestCommit', {}, COMMIT_MAC_PROFILE],
    ['com.atproto.space.getRepo', {}, COMMIT_MAC_PROFILE],
  ]) {
    const without = await readerCall(method, query)
    assert.equal(without.status, 400)
    assert.match(without.bytes.toString('utf8'), /InvalidSpaceMac/)
    assert.equal((await readerCall(method, query, mac)).status, 200)
  }
  assert.equal((await readerCall('com.atproto.space.listRecords', { collection: PROFILE })).status, 200)
  const archive = await readerCall('com.atproto.space.getRepo', {}, COMMIT_MAC_PROFILE)
  assert.equal(archive.type, 'application/vnd.dasl.star')
  pass('record reads, getLatestCommit and getRepo each need a MAC request (InvalidSpaceMac without one) and answer with one; listRecords needs only the credential; a reader can fetch the Space archive')
  const outside = await fetch(xrpc(homeC.pds, 'com.atproto.space.authorizeSpaceSync'), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ space: ash.space, credentialKey: ashReader.did(), clientAttestation: attestation(worldHangouts, `${homeC.accounts}/v1/elsewhere/${worldHangouts.id}/client-metadata.json`, ash.did) }),
  })
  assert.equal(outside.status, 400)
  pass('authorizeSpaceSync is decided by the Space policy, not by the address path: the standby (client address /v1/standby/..., outside /v1/apps/) is admitted, a client address that is not in the policy is refused')

  step('11. After the takeover River signs in at home B with her own email, and only she reads her chats')
  const basicAdmin = { authorization: `Basic ${Buffer.from(`admin:${homeB.admin}`).toString('base64')}` }
  assert.equal((await rpc(homeB, 'com.atproto.admin.getAccountInfo', { headers: basicAdmin }, { did: river.did })).email, 'river-a@example.test')
  assert.match((await rpc(homeC, 'com.atproto.admin.getAccountInfo', { headers: { authorization: `Basic ${Buffer.from(`admin:${homeC.admin}`).toString('base64')}` } }, { did: ash.did })).email, /^member-[a-z2-7]{8}@example\.test$/)
  pass('River\'s account at home B has her own email; Ash, who sent none, has the invented one as before')
  mailbox.length = 0
  await rpc(homeB, 'com.atproto.server.requestPasswordReset', { body: { email: 'river-a@example.test' } })
  const mail = await until('the reset mail at the mail catcher', () => mailbox.find(item => item.code && item.to.some(line => line.includes('river-a@example.test'))), 20_000)
  assert.match(mail.code, /^[A-Z0-9]{5}-[A-Z0-9]{5}$/)
  pass('home B mailed a reset code to her address (caught by the lab mail catcher)')
  const newPassword = randomBytes(24).toString('base64url')
  await rpc(homeB, 'com.atproto.server.resetPassword', { body: { token: mail.code, password: newPassword } })
  await assert.rejects(() => rpc(homeB, 'com.atproto.server.createSession', { body: { identifier: result.credentials.handle, password: result.credentials.password } }))
  const signedIn = await rpc(homeB, 'com.atproto.server.createSession', { body: { identifier: result.credentials.handle, password: newPassword } })
  assert.equal(signedIn.did, river.did)
  pass('she chose a password with the code and signed in; the old password the app held stopped working')
  const riverChatsAfter = await ownerRecords(river, homeB, signedIn, river.chatSpace)
  assert.equal(chatCopyOf(riverChatsAfter), chatCopyOf(riverChatsBefore))
  assert.deepEqual(
    riverChatsAfter.map(({ collection, rkey, value }) => ({ collection, rkey, value })).sort((a, b) => `${a.collection}${a.rkey}`.localeCompare(`${b.collection}${b.rkey}`)),
    riverChatsBefore.map(({ collection, rkey, value }) => ({ collection, rkey, value })).sort((a, b) => `${a.collection}${a.rkey}`.localeCompare(`${b.collection}${b.rkey}`)),
  )
  pass('with that sign-in she reads the same 232 chat records as before the takeover, each unchanged')
  const refusedApps = []
  for (const app of apps) {
    const response = await fetch(xrpc(homeB.pds, 'com.atproto.space.authorizeSpaceSync'), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ space: river.chatSpace, credentialKey: (await P256Keypair.create()).did(), clientAttestation: attestation(app, byHomeApp(homeB, app), river.did) }),
    })
    assert.equal(response.status, 400, `${app.name} must be refused`)
    refusedApps.push(app.name)
    // the same app still reads her profile (the profile's sharing list did not change)
    assert.equal((await readFromCurrentHome(app, river)).home, homeB)
  }
  pass(`no app of the profile's sharing list can read the restored chat Space (${refusedApps.join(', ')} refused) while all of them still read her profile`)
  const anonymous = await fetch(xrpc(homeB.pds, 'com.atproto.space.listRecords', { space: river.chatSpace, repo: river.did }))
  assert(anonymous.status >= 400)
  pass('an unauthenticated request for the chats is refused')

  console.log(`\n${checks.length} checks passed.`)
} finally {
  for (const child of children) child.kill()
  for (const listener of listeners) listener.close()
}
