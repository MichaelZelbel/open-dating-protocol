// The scenario of `bash demo/chats-run.sh` (ticket 03, "One command shows with invented people that chats move").
// demo/run.sh starts the lab (two homes, two Cherry Seed instances, no way out to the internet) and runs this file in
// the scenario container. Everything of the run is invented, and everything is removed when it ends.
//
// WHAT IS REAL TODAY and WHAT IS NOT BUILT YET
//   Real now: the mail catcher, the home's own sign-in with an emailed code by a real OAuth client (no browser), a chat
//   Space written and read in a member's own account, the refusals (another app, no permission, no sign-in) and the check
//   `assertNamesNothing`. Also real: two people signing up, liking, matching and chatting in the first app.
//   Every feature of Cherishly issues 330 to 333 (chat copies, connecting an account one has, reading earlier chats in,
//   leaving and deleting everything) is exercised for real. A step that cannot run counts as failed, never as skipped.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { api, browse, eventually, ownerSession, rpc, signUp, syncHomes } from './app-client.mjs'
import { startMailCatcher } from './lab-mail.mjs'
import { partnerEntry, readInstance, renderEnv } from '../deploy/cherry-seed/lib.mjs'

const pdsPackage = fs.realpathSync('/app/node_modules/@atproto/pds')
const requirePds = createRequire(path.join(pdsPackage, 'package.json'))
const loadSdk = name => import(pathToFileURL(requirePds.resolve(name)).href)
const { P256Keypair } = await loadSdk('@atproto/crypto')
const { CLIENT_ATTESTATION_TYP, spaceHostAud } = await loadSdk('@atproto/space')

const NS = 'com.opendatingprotocol'
const DATING_SPACE = `${NS}.datingSpace`
const CHAT_SPACE = `${NS}.chatSpace`
const CHAT = `${NS}.chat`
const CHAT_MESSAGE = `${NS}.chatMessage`
// ---------------------------------------------------------------------------------------------------------------
// the lab: two apps, two homes

const apps = [
  { id: 'cherry-seed', defaultHome: 'a' },
  { id: 'city-walks', defaultHome: 'b' },
].map(app => {
  const stateFile = `/state/cherry-seed/${app.id}`
  const env = readInstance(stateFile)
  const jwk = JSON.parse(env.CS_APP_JWK)
  return {
    ...app, stateFile, env, name: env.CS_NAME,
    origin: `https://${app.id}.odp.test`,
    apiBase: `https://supabase-${app.id}.odp.test:8443`,
    pageBase: `http://${app.id}.odp.test:3000`,
    anonKey: env.ANON_KEY, serviceKey: env.SERVICE_ROLE_KEY, webhookToken: env.CS_WEBHOOK_TOKEN,
    jwk, keys: { privateKey: createPrivateKey({ key: jwk, format: 'jwk' }) },
  }
})
const [app1, app2] = apps
const homes = [
  { id: 'a', name: 'Open Dating Protocol', admin: process.env.ODP_DEMO_ADMIN_A, port: 31401, pdsPort: 31411 },
  { id: 'b', name: 'Open Meet', admin: process.env.ODP_DEMO_ADMIN_B, port: 31402, pdsPort: 31412 },
].map(home => ({
  ...home, hostname: `pds-${home.id}.odp.test`, pds: `https://pds-${home.id}.odp.test`, upstream: `pds-${home.id}`,
  accounts: `https://accounts-${home.id}.odp.test`, password: randomBytes(32).toString('base64url'), feedTokens: new Map(),
}))
const homeOf = id => homes.find(home => home.id === id)
const byHomeApp = (home, app) => `${home.accounts}/v1/apps/${app.id}/client-metadata.json`
const children = []
const listeners = []
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-demo-authorities-'))
const mail = startMailCatcher()
listeners.push(mail.server)

async function json(url, { body, token, headers, method } = {}) {
  const requestHeaders = new Headers(headers)
  if (token) requestHeaders.set('authorization', `Bearer ${token}`)
  if (body !== undefined) requestHeaders.set('content-type', 'application/json')
  const response = await fetch(url, {
    method: method ?? (body === undefined ? 'GET' : 'POST'), headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(15_000),
  })
  const text = await response.text()
  const data = text ? JSON.parse(text) : undefined
  assert(response.ok, `${new URL(url).pathname}: HTTP ${response.status} (${data?.error ?? 'unknown'}, ${data?.message ?? ''})`)
  return { data, headers: response.headers }
}
const xrpc = (base, method, query = {}) => `${base}/xrpc/${method}?${new URLSearchParams(query)}`
const homeRpc = async (home, method, options, query) => (await json(xrpc(home.pds, method, query), options)).data
async function waitFor(url) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return } catch {}
    await delay(500)
  }
  throw new Error(`Service did not start: ${url}`)
}
async function listen(server, port, host) {
  listeners.push(server)
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve))
}
/**
 * Forwards a request as it came, header for header (the home's sign-in page checks the browser's "sec-fetch-*" headers and
 * sets several cookies; a forwarder built on fetch() would change the first and merge the second).
 */
function forward(request, response, target, port) {
  const upstream = http.request({ hostname: target, port, path: request.url, method: request.method, headers: request.headers, timeout: 20_000 }, answer => {
    response.writeHead(answer.statusCode, answer.rawHeaders.length ? Object.fromEntries(Object.entries(answer.headers)) : {})
    answer.pipe(response)
  })
  upstream.on('timeout', () => upstream.destroy(new Error('the home did not answer in time')))
  upstream.on('error', error => {
    if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'DemoProxyError', message: error.message }))
  })
  request.pipe(upstream)
}
async function startRouting() {
  const tls = { key: fs.readFileSync('/demo-tls/key.pem'), cert: fs.readFileSync('/demo-tls/cert.pem') }
  await listen(https.createServer(tls, (request, response) => {
    const pds = homes.find(home => home.hostname === request.headers.host)
    if (pds) return forward(request, response, pds.upstream, 3000)
    const home = homes.find(item => request.headers.host === new URL(item.accounts).host)
    if (!home) return response.writeHead(404).end()
    return forward(request, response, '127.0.0.1', home.port)
  }), 443, '0.0.0.0')
  for (const home of homes) await listen(http.createServer((req, res) => forward(req, res, home.upstream, 3000)), home.pdsPort, '127.0.0.1')
  await listen(http.createServer((req, res) => forward(req, res, 'plc', 3000)), 31410, '127.0.0.1')
}
function installAuthoritySource() {
  fs.cpSync('/code/deploy/authority-service', scratch, { recursive: true, filter: name => !name.split(path.sep).includes('node_modules') })
  const target = path.join(scratch, 'node_modules', '@atproto')
  fs.mkdirSync(target, { recursive: true })
  for (const name of ['crypto', 'space']) fs.symlinkSync(fs.realpathSync(path.resolve(pdsPackage, '..', name)), path.join(target, name), 'dir')
}
async function createAccount(home, name, password, inviteCode) {
  const recovery = await P256Keypair.create()
  const handle = `${name}.${home.hostname}`
  const session = await homeRpc(home, 'com.atproto.server.createAccount', { body: {
    handle, email: `${name}-${home.id}@example.test`, password, inviteCode, recoveryKey: recovery.did(),
  } })
  assert.match(session.did, /^did:plc:[a-z2-7]{24}$/)
  return session
}
async function startAuthority(home) {
  const { code } = await homeRpc(home, 'com.atproto.server.createInviteCode', {
    headers: { authorization: `Basic ${Buffer.from(`admin:${home.admin}`).toString('base64')}` }, body: { useCount: 1 },
  })
  const authority = await createAccount(home, 'authority', home.password, code)
  home.admission = (await homeRpc(home, 'com.atproto.space.createSpace', {
    token: authority.accessJwt, body: { spaceType: DATING_SPACE, skey: 'main', policy: { $type: 'com.atproto.memberspace.policy' } },
  })).space
  const dir = path.join(scratch, home.id)
  fs.mkdirSync(dir)
  const dbPath = path.join(dir, 'admission.sqlite')
  const partnersPath = path.join(dir, 'partners.json')
  fs.writeFileSync(partnersPath, JSON.stringify(Object.fromEntries(apps.map(app => [
    app.id, partnerEntry({ ...app.env, CS_APP_URL: app.origin, CS_API_URL: app.apiBase }),
  ]))), { mode: 0o600 })
  children.push(spawn('node', [path.join(scratch, 'server.mjs')], {
    cwd: scratch, stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env, ODP_ADMISSION_PORT: String(home.port), ODP_PDS_URL: `http://127.0.0.1:${home.pdsPort}`,
      ODP_PUBLIC_PDS_URL: home.pds, ODP_ACCOUNTS_ORIGIN: home.accounts,
      ODP_HOME_APP_ID: apps.find(app => app.defaultHome === home.id).id, ODP_SPACE_URI: home.admission,
      ODP_SPACE_AUTHORITY_DID: authority.did, ODP_SPACE_AUTHORITY_HANDLE: authority.handle, ODP_SPACE_AUTHORITY_PASSWORD: home.password,
      ODP_PARTNERS_FILE: partnersPath, ODP_ADMISSION_DB: dbPath, PDS_ADMIN_PASSWORD: home.admin,
      ODP_ALLOW_LOCAL_PLC: 'true', ODP_PLC_URL: 'http://127.0.0.1:31410',
      // the admission service asks a member's home, when the member withdraws, over the lab's own address
      ODP_LAB_WRITER_PDS_URL: `http://127.0.0.1:${home.pdsPort}`,
    },
  }))
  await waitFor(`${home.accounts}/health`)
  for (const app of apps) {
    const tokenPath = path.join(dir, `${app.id}.token`)
    const reg = spawnSync('node', [path.join(scratch, 'register-client.mjs'), app.id, dbPath, tokenPath])
    assert.equal(reg.status, 0, reg.stderr?.toString())
    home.feedTokens.set(app.id, fs.readFileSync(tokenPath, 'utf8').trim())
  }
}
function writeInstanceSettings() {
  for (const app of apps) {
    const home = homeOf(app.defaultHome)
    const settings = {
      CS_LAB_MODE: 'true',
      CS_FEED_TOKEN: home.feedTokens.get(app.id),
      CS_HOMES: JSON.stringify({ primary: 'local', defaultBackup: null, homes: [{
        id: 'local', name: home.name, pdsUrl: home.pds, handleDomain: home.hostname, backup: false,
        accountsUrl: home.accounts, spaceUri: home.admission, appJwk: app.jwk,
      }] }),
      CS_PROFILE_HOMES: JSON.stringify(homes.map(source => ({
        accounts: source.accounts, appId: app.id, feedToken: source.feedTokens.get(app.id),
        pdsOrigins: [source.pds], appJwk: app.jwk, allowExamples: true,
      }))),
    }
    fs.writeFileSync(path.join(app.stateFile, 'instance.env'), renderEnv({ ...app.env, ...settings }), { mode: 0o600 })
  }
}
async function waitForInstances() {
  fs.writeFileSync('/handshake/homes-ready', '')
  for (let attempt = 0; !fs.existsSync('/handshake/instances-ready'); attempt += 1) {
    assert(!fs.existsSync('/handshake/instances-aborted'), 'The launcher stopped before the instances were ready')
    assert(attempt < 900, 'The instances did not start')
    await delay(1000)
  }
  for (const app of apps) {
    for (const name of ['odp-bind', 'odp-managed']) {
      await eventually(`${app.name} function ${name}`, async () => {
        const response = await fetch(`${app.apiBase}/functions/v1/${name}`, { headers: { apikey: app.anonKey } }).catch(() => null)
        return response?.status ?? 0
      }, status => status > 0 && status < 500, 180)
    }
  }
}
/** The launcher stops an app when asked (the scenario cannot reach Docker): used where the first app "is stopped". */
async function stopApp(app) {
  fs.writeFileSync(`/handshake/stop-${app.id}`, '')
  for (let attempt = 0; !fs.existsSync(`/handshake/stopped-${app.id}`); attempt += 1) {
    assert(attempt < 120, `The launcher did not stop ${app.name}`)
    await delay(1000)
  }
  const reachable = await fetch(`${app.apiBase}/rest/v1/`, { headers: { apikey: app.anonKey }, signal: AbortSignal.timeout(5000) }).then(() => true, () => false)
  assert(!reachable, `${app.name} still answers after it was stopped`)
}

// ---------------------------------------------------------------------------------------------------------------
// the home's own sign-in: OAuth with an emailed code, by a plain client (no browser)
// This is what a person's browser does at the home's page: "Forgot?" mails a code, the code and a new password open
// the account, the person signs in and allows the app. The same endpoints answer the browser's page.

const b64u = buffer => Buffer.from(buffer).toString('base64url')
const sha256 = input => createHash('sha256').update(input).digest()
/**
 * The client an app signs a member in with at their home. The app serves its client document (and with it the one list of
 * permissions it asks for) at /odp-client-metadata.json; a home in the closed lab takes a loopback client that carries the same
 * list in its name, as the app's own lab client does (client-metadata.ts, labClientMetadata).
 */
async function appClient(app) {
  const document = (await json(`${app.pageBase}/odp-client-metadata.json`)).data
  assert.equal(document.client_name, app.name, `${app.name} serves a client document that names another app`)
  assert(document.scope?.includes(CHAT_SPACE), `The permission ${app.name} asks for does not cover the chat Space`)
  const redirect = 'http://127.0.0.1:3000/open-dating'
  return { name: app.name, scope: document.scope, redirect, clientId: `http://localhost?${new URLSearchParams({ redirect_uri: redirect, scope: document.scope })}` }
}

/** A request with exactly the headers given: the home's page checks the browser's own "sec-fetch-*" headers, which fetch() would overwrite. */
function rawRequest(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const request = https.request({ hostname: target.hostname, port: target.port || 443, path: target.pathname + target.search, method, headers, timeout: 15_000 }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }))
    })
    request.on('timeout', () => request.destroy(new Error(`${target.pathname} did not answer in time`)))
    request.on('error', reject)
    request.end(body)
  })
}
function cookieJar() {
  const jar = new Map()
  return {
    keep(response) { for (const line of [response.headers['set-cookie'] ?? []].flat()) { const [pair] = line.split(';'); const i = pair.indexOf('='); jar.set(pair.slice(0, i), pair.slice(i + 1)) } },
    header: () => [...jar].map(([name, value]) => `${name}=${value}`).join('; '),
    get: name => jar.get(name),
  }
}
function dpopClient() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const { kty, crv, x, y } = publicKey.export({ format: 'jwk' })
  const nonces = new Map()
  const proof = (method, url, { token, nonce } = {}) => {
    const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: { kty, crv, x, y } }
    const payload = { jti: randomUUID(), htm: method, htu: url.split('?')[0], iat: Math.floor(Date.now() / 1000),
      ...(nonce ? { nonce } : {}), ...(token ? { ath: b64u(sha256(token)) } : {}) }
    const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`
    return `${input}.${b64u(sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' }))}`
  }
  /** fetch with a DPoP proof; one retry when the server asks for its nonce. */
  async function fetchDpop(url, init = {}, { token } = {}) {
    const method = init.method ?? 'GET'
    const origin = new URL(url).origin
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(15_000), headers: {
        ...init.headers, dpop: proof(method, url, { token, nonce: nonces.get(origin) }), ...(token ? { authorization: `DPoP ${token}` } : {}),
      } })
      const nonce = response.headers.get('dpop-nonce')
      if (nonce) nonces.set(origin, nonce)
      if (attempt === 0 && nonce && (response.status === 400 || response.status === 401)) {
        const text = await response.clone().text()
        if (/use_dpop_nonce/.test(text) || /use_dpop_nonce/.test(response.headers.get('www-authenticate') ?? '')) continue
      }
      return response
    }
  }
  return { fetchDpop }
}

/**
 * Signs a person in at their home the way the app's page sends them: the home's own page, an emailed code, a new
 * password of the person's own, then "allow". Returns a connection that calls the home with the person's narrow
 * permission.
 */
async function signInAtHome(person, app) {
  const { clientId, redirect, scope } = await appClient(app)
  const home = person.home
  const meta = (await json(`${home.pds}/.well-known/oauth-authorization-server`)).data
  const dpop = dpopClient()
  const verifier = b64u(randomBytes(32))
  const state = b64u(randomBytes(12))
  const par = await dpop.fetchDpop(meta.pushed_authorization_request_endpoint, { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, response_type: 'code', code_challenge: b64u(sha256(verifier)), code_challenge_method: 'S256',
      state, redirect_uri: redirect, scope }) })
  const parBody = await par.json()
  assert(par.ok && parBody.request_uri, `The home refused the sign-in request (HTTP ${par.status} ${parBody.error ?? ''} ${parBody.error_description ?? ''})`)
  const authorize = `${meta.authorization_endpoint}?${new URLSearchParams({ client_id: clientId, request_uri: parBody.request_uri })}`
  const jar = cookieJar()
  const page = await rawRequest(authorize, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document',
    accept: 'text/html', 'user-agent': 'lab-client' } })
  jar.keep(page)
  const pageText = page.text
  assert.equal(page.status, 200, `The home's sign-in page answered HTTP ${page.status}: ${pageText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 300)}`)
  const issuer = new URL(home.pds)
  const call = async (endpoint, body) => {
    const payload = JSON.stringify(body)
    const response = await rawRequest(`${home.pds}/@atproto/oauth-provider/~api${endpoint}`, { method: 'POST', headers: {
      'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), origin: issuer.origin, referer: authorize, 'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'same-origin', 'sec-fetch-dest': 'empty', cookie: jar.header(), 'x-csrf-token': jar.get('csrf-token') ?? '', 'user-agent': 'lab-client', accept: 'application/json' }, body: payload })
    jar.keep(response)
    let data = {}
    try { data = JSON.parse(response.text) } catch {}
    assert(response.status >= 200 && response.status < 300, `The home's sign-in page refused ${endpoint} (HTTP ${response.status} ${data.error ?? ''} ${data.message ?? data.error_description ?? response.text.slice(0, 200)})`)
    return data
  }
  if (!jar.get('csrf-token')) {
    // The page sets its CSRF cookie on the first API answer when it is not there yet; ask once to get it, then retry.
    await call('/reset-password-request', { identifier: person.email, locale: 'en' }).catch(() => {})
  }
  const since = Date.now() - 1000
  await call('/reset-password-request', { identifier: person.email, locale: 'en' })
  const code = await mail.codeFor(person.email, { since })
  assert.match(code, /^[A-Z0-9]{5}-[A-Z0-9]{5}$/)
  person.ownPassword = `Own-${b64u(randomBytes(12))}-1`
  await call('/reset-password-confirm', { token: code, password: person.ownPassword })
  const signedIn = await call('/sign-in', { locale: 'en', identifier: person.email, password: person.ownPassword, remember: true })
  assert(signedIn.account, `The home gave no account after the sign-in (${Object.keys(signedIn).join(', ')})`)
  const signedInDid = signedIn.account.sub ?? signedIn.account.did
  assert.equal(signedInDid, person.did, `The home signed in another account than the person's own (account fields: ${Object.keys(signedIn.account).join(', ')})`)
  const consent = await call('/consent', { did: person.did, ...(scope ? { scope } : {}) })
  const back = new URL(consent.url)
  const returned = back.searchParams.get('code')
  assert(returned, `The home did not hand the app a code (${back.searchParams.get('error') ?? 'no error given'})`)
  assert.equal(back.searchParams.get('state'), state)
  const tokenResponse = await dpop.fetchDpop(meta.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: returned, redirect_uri: redirect, client_id: clientId, code_verifier: verifier }) })
  const tokens = await tokenResponse.json()
  assert(tokenResponse.ok && tokens.access_token, `The home gave no token (HTTP ${tokenResponse.status} ${tokens.error ?? ''} ${tokens.error_description ?? ''})`)
  assert.equal(tokens.sub, person.did)
  const connection = {
    did: tokens.sub, scope: tokens.scope, home,
    /** A call to the person's home with the person's narrow permission; returns status and body, never throws on a refusal. */
    async xrpc(method, { body, query } = {}) {
      const url = xrpc(home.pds, method, query ?? {})
      const response = await dpop.fetchDpop(url, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { token: tokens.access_token })
      const text = await response.text()
      return { status: response.status, ok: response.ok, body: text ? JSON.parse(text) : undefined }
    },
  }
  person.connection = connection
  person.connections = { ...person.connections, [app.id]: connection }
  return connection
}

// ---------------------------------------------------------------------------------------------------------------
// chat records, as the tickets define them (lexicons/com/opendatingprotocol/chat.json, chatMessage.json)

const TID_ALPHABET = '234567abcdefghijklmnopqrstuvwxyz'
let lastTid = 0n
function tid() {
  let stamp = BigInt(Date.now()) * 1000n
  if (stamp <= lastTid) stamp = lastTid + 1n
  lastTid = stamp
  let value = (stamp << 10n) | BigInt(randomBytes(1)[0] & 0x3ff)
  let out = ''
  for (let i = 0; i < 13; i += 1) { out = TID_ALPHABET[Number(value & 31n)] + out; value >>= 5n }
  return out
}
const newSecret = () => b64u(randomBytes(32))
/** The commitment to the other side: base64url(SHA-256("com.opendatingprotocol.chat.v1\n" + their secret + "\n" + their DID)). */
const commitment = (theirSecret, theirDid) => b64u(sha256(`${CHAT}.v1\n${theirSecret}\n${theirDid}`))
const chatSpaceUri = did => `at:space/${did}/${CHAT_SPACE}/chats`

/** What Cherishly's copy writer (issue 330) will write; the lab writes the same shapes to prove the home side. */
async function writeChatCopy(connection, { chatKey = tid(), mine, peer, app = app1.name, messages }) {
  const space = chatSpaceUri(connection.did)
  const created = await connection.xrpc('com.atproto.space.createSpace', { body: { spaceType: CHAT_SPACE, skey: 'chats', policy: { $type: 'com.atproto.personalspace.policy' } } })
  assert(created.ok || created.status === 409 || /exist/i.test(JSON.stringify(created.body ?? {})), `The home would not make the chat Space (HTTP ${created.status} ${created.body?.error ?? ''} ${created.body?.message ?? ''})`)
  const now = new Date().toISOString()
  const put = (collection, rkey, record) => connection.xrpc('com.atproto.space.putRecord', { body: { space, repo: connection.did, collection, rkey, validate: false, record: { $type: collection, ...record } } })
  const chat = await put(CHAT, chatKey, { createdAt: now, updatedAt: now, app, kind: 'date', ...(mine ? { mine } : {}), ...(peer ? { peer } : {}) })
  assert(chat.ok, `The home refused the chat record (HTTP ${chat.status} ${chat.body?.error ?? ''})`)
  const keys = []
  for (const message of messages) {
    const key = tid()
    const written = await put(CHAT_MESSAGE, key, { chat: chatKey, mine: message.mine, ...(message.mine ? { person: message.person } : { speaker: 1 }), text: message.text, createdAt: new Date().toISOString(), via: 'person' })
    assert(written.ok, `The home refused a chat message (HTTP ${written.status} ${written.body?.error ?? ''})`)
    keys.push(key)
  }
  return { chatKey, messageKeys: keys }
}
/** Reads from a person's home with the app's own open session of the account (the home answers; the app's database is not asked). */
function managedReader(person, session) {
  return { did: person.did, async xrpc(method, { query } = {}) {
    const response = await fetch(xrpc(person.home.pds, method, query ?? {}), { headers: { authorization: `Bearer ${session.accessJwt}` }, signal: AbortSignal.timeout(15_000) })
    const text = await response.text()
    return { status: response.status, ok: response.ok, body: text ? JSON.parse(text) : undefined }
  } }
}
async function readChatSpace(connection, did = connection.did) {
  const space = chatSpaceUri(did)
  const list = async collection => {
    const answer = await connection.xrpc('com.atproto.space.listRecords', { query: { space, repo: did, collection } })
    assert(answer.ok, `The home refused to list ${collection} (HTTP ${answer.status} ${answer.body?.error ?? ''})`)
    return (answer.body.records ?? []).map(record => ({ key: record.rkey ?? record.uri?.split('/').pop(), ...record.value }))
  }
  return { chats: await list(CHAT), messages: await list(CHAT_MESSAGE) }
}

// ---------------------------------------------------------------------------------------------------------------
// what a person must not learn: the other person's name, DID, handle, picture, link, or a way to write

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Everything that identifies a person: collected from the lab's own records of them. */
function identifiersOf(person) {
  const items = [
    ['name', person.name], ['display name', person.label], ['DID', person.did], ['handle', person.handle], ['email', person.email],
    ['headline', person.headline], ['household', person.householdId], ['listing', person.listingId], ['account id', person.userId],
    ['home address of the account', person.did && person.home ? `${person.home.pds}/xrpc/com.atproto.repo.describeRepo?repo=${person.did}` : undefined],
    ['Space address', person.spaceUri],
    ...(person.pictures ?? []).map(picture => ['picture', picture]),
  ]
  return items.filter(([, value]) => typeof value === 'string' && value.length >= 3)
}
function textsIn(value, out = []) {
  if (value === null || value === undefined) return out
  if (typeof value === 'string') {
    out.push(value)
    try { const decoded = decodeURIComponent(value); if (decoded !== value) out.push(decoded) } catch {}
    return out
  }
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) return textsIn(Buffer.from(value).toString('utf8'), out)
  if (Array.isArray(value)) { for (const item of value) textsIn(item, out); return out }
  if (typeof value === 'object') { for (const [key, item] of Object.entries(value)) { out.push(key); textsIn(item, out) } return out }
  out.push(String(value))
  return out
}
/**
 * Walks any answer of a server (an object, a list, JSON text, a page's HTML or text) for the other person: their
 * name, DID, handle, email, headline, picture address, profile or listing address, and any link or write address
 * built from them. Throws one plain sentence that names WHAT was found (never the value), so a log never repeats it.
 */
export function assertNamesNothing(value, person, what = 'the answer') {
  const found = new Set()
  const texts = textsIn(value)
  for (const text of texts) {
    const flat = text.toLowerCase()
    for (const [kind, needle] of identifiersOf(person)) {
      const lower = needle.toLowerCase()
      const short = /^[\p{L}\p{N} ]+$/u.test(needle) && needle.length <= 12
      if (short ? new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(lower)}(?![\\p{L}\\p{N}])`, 'u').test(flat) : flat.includes(lower)) found.add(kind)
    }
  }
  if (found.size) throw new Error(`${what} shows ${[...found].join(', ')} of ${person.label ?? person.name}, and it must show nothing of them`)
}
/** The same check for a page: its visible text and its links. */
async function assertPageNamesNothing(url, person) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) })
  assertNamesNothing(await response.text(), person, `the page ${new URL(url).pathname}`)
}

// ---------------------------------------------------------------------------------------------------------------
// the steps, each tied to one of the six cases of ticket 03

class NotBuilt extends Error {}
/** Fails the step in plain words until the app feature exists; `endpoint` says exactly what is still to be written in. */
const notBuilt = (issue, what, endpoint) => { throw new NotBuilt(`not built yet (Cherishly issue ${issue}): ${what}. TO FILL: ${endpoint}`) }

const results = []
const failed = new Set()
async function step(id, caseNo, title, run, { needs = [] } = {}) {
  let outcome = { ok: true }
  const missing = needs.filter(need => failed.has(need))
  if (missing.length) outcome = { ok: false, why: `not run, because step ${missing.join(' and ')} did not pass` }
  else {
    try { await run() } catch (error) { outcome = { ok: false, why: error instanceof Error ? error.message : String(error) } }
  }
  if (!outcome.ok) failed.add(id)
  results.push({ id, caseNo, title, ...outcome })
  console.log(`  ${outcome.ok ? 'ok  ' : 'FAIL'}  ${id}  ${title}${outcome.ok ? '' : `\n        ${outcome.why}`}`)
}

// ---- the helpers the app features will fill in ---------------------------------------------------------------

/** A call to one of the app's functions as a signed-in member; refusals come back as data. */
async function rpcFunction(app, name, token, body) {
  const response = await fetch(`${app.apiBase}/functions/v1/${name}`, { method: 'POST', signal: AbortSignal.timeout(60_000), headers: { 'content-type': 'application/json', apikey: app.anonKey, authorization: `Bearer ${token}`, origin: app.env.CS_APP_URL }, body: JSON.stringify(body) })
  const text = await response.text()
  const data = text ? JSON.parse(text) : {}
  return { status: response.status, ...data }
}
/** A person signs up in an app: a real account at the app and, through the app's own server, at its home. */
/** Like signUp, but the wizard makes the household the caller names (a couple, with the partner still to join). */
async function signUpAs(app, person, household, listing) {
  await api(app, '/auth/v1/signup', { body: { email: person.email, password: person.password, data: { name: person.name, age: 30, adult: true, consent: true } } })
  const session = await api(app, '/auth/v1/token?grant_type=password', { body: { email: person.email, password: person.password } })
  await rpc(app, 'finish_wizard', session.access_token, { p_household: household,
    p_listing: listing ?? { meet: ['Woman'], open_to: household.kind === 'couple' ? ['social', 'invite_single'] : ['dating'], where: ['vrchat'], headline: person.headline } })
  return session.access_token
}
async function joinApp(app, person, { household, listing } = {}) {
  person.app = app
  person.token = household ? await signUpAs(app, person, household, listing) : await signUp(app, person)
  const account = await rpc(app, 'my_account', person.token)
  person.householdId = account.household_id
  const session = await ownerSession(app, person.token)
  Object.assign(person, { did: session.did, session, spaceUri: session.spaceUri, home: homes.find(home => home.pds === session.pdsUrl) })
  assert(person.home, `${person.label}'s account is at a home the lab does not know (${session.pdsUrl})`)
  // What the app does after the wizard for an account Cherishly manages: the profile and listing go to the member's own
  // Space on the home and are linked to the app's profile (the assistant's first-profile operation does exactly that,
  // and resumes the profile the wizard already made). Without the link the app keeps no chat copies for the person.
  const assistantKey = await rpc(app, 'rotate_assistant_key', person.token)
  const bound = await api(app, '/functions/v1/odp-managed', { body: { operation: 'assistant-create-profile', key: assistantKey, args: { listing: { headline: person.headline } } } })
  assert(bound.ok, `${person.label}'s profile could not be saved to the home and linked (${JSON.stringify(bound).slice(0, 200)})`)
  person.handle = (await homeRpc(person.home, 'com.atproto.repo.describeRepo', {}, { repo: person.did })).handle
  const listings = await api(app, `/rest/v1/listings?select=id&household_id=eq.${person.householdId}`, { key: app.serviceKey })
  person.listingId = listings[0]?.id
  return person
}
/** Two people chat in an app that has them both: one likes, the other answers, the chat opens (all of it exists today). */
async function openChat(app, from, to) {
  const like = await rpc(app, 'send_like', from.token, { p_listing_id: to.listingId, p_reason: OPENER })
  await rpc(app, 'answer_like', to.token, { p_like_id: like.id, p_answer: 'yes' })
  const [conversation] = await rpc(app, 'list_conversations', to.token)
  assert(conversation?.id, 'No chat opened after the like was answered')
  return conversation.id
}
const send = (app, from, conversationId, text) => rpc(app, 'send_message', from.token, { p_conversation_id: conversationId, p_text: text })
async function readMessages(app, person, conversationId) {
  const read = await rpc(app, 'read_messages', person.token, { p_conversation_id: conversationId })
  return read.messages ?? []
}
/**
 * Issue 330: the writer in odp-managed puts every new message into both people's own accounts. In the lab the writer is called
 * the way the database's once-a-minute job calls it, with the key the lab invented for this instance (ODP_CHAT_COPIES_KEY), so a
 * run does not wait for the minute. The writer answers at once and works on in the background, so `until` (what the caller wants to
 * see at the homes) is asked again, and the writer called again, until it is true.
 */
async function drainCopies(app, until, seconds = 90) {
  const call = async () => {
    const response = await fetch(`${app.apiBase}/functions/v1/odp-managed`, { method: 'POST', signal: AbortSignal.timeout(30_000),
      headers: { 'content-type': 'application/json', apikey: app.anonKey, authorization: `Bearer ${app.env.CS_CHAT_COPIES_KEY}` }, body: JSON.stringify({ operation: 'copy-chats' }) })
    assert.equal(response.status, 202, `The chat copy writer of ${app.name} answered HTTP ${response.status}`)
  }
  await call()
  if (!until) return
  const deadline = Date.now() + seconds * 1000
  for (let round = 0; ; round += 1) {
    const state = await until()
    if (state === true) return
    assert(Date.now() < deadline, `The chat copies did not reach the homes within ${seconds} seconds (${state || 'nothing arrived'})`)
    await delay(2000)
    if (round % 3 === 2) await call()
  }
}
/** Issue 331: connects an account the person already has to this app: the app's login, the home's own page, the app's link. */
async function connectExistingAccount(person, app) {
  // 1. A login at the app, as the sign-up page makes it, but no profile and no account: that is the "I already have a profile" door.
  //    (In the lab the app's own login needs no emailed code: its mail setting confirms an address at once.)
  const login = { email: person.email, password: `${person.password}-${app.id}` }
  // (a login that is already there, from an earlier sign-in of this person, is used again)
  await api(app, '/auth/v1/signup', { body: { ...login, data: { name: person.name, age: 30, adult: true, consent: true } } }).catch(error => { if (!/already|registered|exists/i.test(String(error.message))) throw error })
  const appToken = (await api(app, '/auth/v1/token?grant_type=password', { body: login })).access_token
  // 2. The home's own page: an emailed code, the person's own password, allow. Read from the lab's mail catcher.
  const connection = await signInAtHome(person, app)
  // 3. What the app's page asks the home before it connects anything (connect-account.ts, askHome).
  const delegation = await connection.xrpc('com.atproto.space.getDelegationToken', { query: { space: person.spaceUri } })
  assert(delegation.ok && delegation.body?.token, `The home gave ${person.label}'s browser no proof for the profile Space (HTTP ${delegation.status} ${delegation.body?.error ?? ''})`)
  const sharing = await connection.xrpc('com.atproto.space.getSpace', { query: { space: person.spaceUri } })
  assert(sharing.ok && sharing.body?.policy?.publicRead === true, `The profile Space of ${person.label} is not open to apps (HTTP ${sharing.status})`)
  // 4. The app's server decides, on the proof alone, whether the account may be connected to the login that sent it.
  const connected = await rpcFunction(app, 'odp-bind', appToken, { operation: 'connectAccount', delegationToken: delegation.body.token })
  assert(connected.ok && connected.did === person.did, `${app.name} did not connect ${person.label}'s own account (${JSON.stringify(connected).slice(0, 160)})`)
  // 5. The app joins the profile's sharing list, with every other app kept (account-space.ts, shareWithApp).
  const apps = new Set(sharing.body.policy.allowedApps ?? [])
  if (!apps.has(connected.clientId)) {
    const shared = await connection.xrpc('com.atproto.space.updateSpace', { body: { space: person.spaceUri, policy: { ...sharing.body.policy, allowedApps: [...apps, connected.clientId] } } })
    assert(shared.ok, `The home would not add ${app.name} to the sharing list (HTTP ${shared.status} ${shared.body?.error ?? ''})`)
  }
  // (the connection is the app's own record of which account belongs to the login; read with the lab's service key, not through a page)
  const rows = await api(app, `/rest/v1/odp_connected_accounts?select=did&did=eq.${encodeURIComponent(person.did)}`, { key: app.serviceKey })
  assert.equal(rows.length, 1, `${app.name} does not hold the account of ${person.label} as connected after connecting`)
  person.appTokens = { ...person.appTokens, [app.id]: appToken }
  person.clientIds = { ...person.clientIds, [app.id]: connected.clientId }
  // 6. "Is this you?": the app takes the profile that is kept in the account as this login's own (ConnectAccount.tsx `use`): the household and
  //    profile here are made from it (the wizard), and the account's profile is linked to them (`bindOwner`). Without this link the app
  //    has no account of the person's to bring chats in from.
  if (!(await rpc(app, 'my_odp_link', appToken))?.did) {
    const profiles = await connection.xrpc('com.atproto.space.listRecords', { query: { space: person.spaceUri, repo: person.did, collection: `${NS}.profile` } })
    const memberKey = profiles.body?.records?.find(record => record.rkey === 'self')?.value?.people?.[0]?.memberKey
    assert(memberKey, `${person.label}'s profile in their own account names no member to claim (HTTP ${profiles.status})`)
    await rpc(app, 'finish_wizard', appToken, {
      p_household: { kind: 'single', me: { genders: ['Woman'] }, partners: [] },
      p_listing: { meet: ['Woman', 'Man'], open_to: person.openTo, where: ['vrchat'], headline: person.headline },
    })
    const bound = await rpcFunction(app, 'odp-bind', appToken, { operation: 'bindOwner', ownerMemberKey: memberKey })
    assert(bound.ok && bound.did === person.did, `${app.name} did not link ${person.label}'s profile to the login (${JSON.stringify(bound).slice(0, 200)})`)
  }
  return connection
}
// ---- earlier chats (issue 332): what the app's own browser does, done here with the person's own sign-in ----------

const loginToken = (app, person) => person.appTokens?.[app.id] ?? (app === app1 ? person.token : undefined)
const KEY = /^[2-7a-j][2-7a-z]{12}$/
const LOWEST_KEY = '2222222222222'
/** Text a database can hold (src/lib/open-dating/chat-import.ts, `text`). */
const clean = value => (typeof value === 'string' ? value.slice(0, 5000).replaceAll('\u0000', '').replace(/\p{Cs}/gu, '') : undefined)
const fieldsOf = record => (record.value !== null && typeof record.value === 'object' ? record.value : {})
const chatOf = record => {
  const v = fieldsOf(record)
  return { key: clean(record.rkey), createdAt: clean(v.createdAt), app: clean(v.app), kind: clean(v.kind), ended: v.ended === true, blocked: v.blocked === true,
    note: clean(v.note), mine: clean(v.mine), peer: clean(v.peer), own: clean(v.own) }
}
const messageOf = record => {
  const v = fieldsOf(record)
  return { key: clean(record.rkey), chat: clean(v.chat), mine: typeof v.mine === 'boolean' ? v.mine : undefined, person: clean(v.person),
    speaker: Number.isInteger(v.speaker) ? v.speaker : undefined, text: clean(v.text), createdAt: clean(v.createdAt), via: clean(v.via) }
}
/** What reads the person's own chat Space in this app: their own sign-in at the home, or, for an account the first app manages, the app's open session of it. */
async function homeReader(app, person) {
  return person.connections?.[app.id] ?? managedReader(person, await ownerSession(app, person.token))
}
async function pageOf(reader, did, collection, cursor) {
  const answer = await reader.xrpc('com.atproto.space.listRecords', { query: { space: chatSpaceUri(did), repo: did, collection, limit: '100', ...(cursor === null ? {} : { cursor }) } })
  if (!answer.ok) throw Object.assign(new Error(`The home refused to list ${collection} (HTTP ${answer.status} ${answer.body?.error ?? ''})`), { status: answer.status, code: answer.body?.error })
  const records = Array.isArray(answer.body?.records) ? answer.body.records : []
  const next = typeof answer.body?.cursor === 'string' && answer.body.cursor ? answer.body.cursor : null
  return { records: records.slice(0, 100), next: next === cursor ? null : next }
}
const keysOf = page => page.records.map(record => record.rkey).filter(key => typeof key === 'string' && KEY.test(key))
/** The same steps as src/lib/open-dating/chat-import.ts `bringIn`: my_chat_reading, the chats, connect_my_chats, the messages, connect_my_chats. */
async function bringIn(app, person) {
  const token = loginToken(app, person)
  assert(token, `${person.label} has no login at ${app.name} yet`)
  const tell = (name, args) => rpc(app, name, token, args)
  const account = await tell('my_chat_reading')
  assert(account?.did, `${app.name} knows no account of ${person.label} to bring chats in from`)
  assert.equal(account.did, person.did, `${app.name} would read another account than ${person.label}'s own`)
  const reader = await homeReader(app, person)
  const did = account.did
  try {
    let cursor = null
    for (let pages = 0; pages < 40; pages += 1) {
      const page = await pageOf(reader, did, CHAT, cursor)
      if (page.records.length) await tell('bring_chats', { p_did: did, p_chats: page.records.map(chatOf) })
      if (page.next === null) break
      cursor = page.next
    }
    // all chats were handed in: from now on every block counts and the profile shows (Cherishly PR 344)
    await tell('connect_my_chats', { p_did: did, p_read: true })
    const reading = await tell('my_chat_reading')
    assert.equal(reading?.did, did)
    await bringMessages(app, token, reader, reading)
  } catch (problem) {
    if (['SpaceNotFound', 'RepoNotFound'].includes(problem?.code)) { await tell('connect_my_chats', { p_did: did, p_read: true }); return }
    throw problem
  }
  await tell('connect_my_chats', { p_did: did })
}
async function bringMessages(app, token, reader, reading) {
  const { did } = reading
  const hand = async (page, mark) => (await rpc(app, 'bring_chat_messages', token, { p_did: did, p_messages: page.records.map(messageOf), p_mark: mark })).room
  const nothing = { records: [], next: null }
  let pages = 0
  const read = cursor => { assert(++pages <= 2500, 'The home never came to an end'); return pageOf(reader, did, CHAT_MESSAGE, cursor) }
  let newest = reading.newest ?? LOWEST_KEY
  let rest = reading.rest
  if (!reading.whole) {
    let cursor = null
    let top
    for (;;) {
      const page = await read(cursor)
      const keys = keysOf(page)
      top ??= keys[0]
      const reached = page.next === null || keys.some(key => key <= newest)
      const mark = reached ? { newest: top ?? newest, rest, whole: false } : null
      if (!(await hand(page, mark))) { await hand(nothing, { newest: top ?? newest, rest: null, whole: true }); return }
      if (reached) break
      cursor = page.next
    }
    newest = top ?? newest
    if (rest === null) return
  } else rest = null
  let fromTop = reading.whole
  for (;;) {
    let page
    try { page = await read(rest) } catch (error) {
      if (fromTop || error.status !== 400) throw error
      fromTop = true; rest = null; continue
    }
    if (fromTop && rest === null) newest = keysOf(page)[0] ?? LOWEST_KEY
    rest = page.next
    const room = await hand(page, { newest, rest, whole: true })
    if (!room && rest !== null) await hand(nothing, { newest, rest: null, whole: true })
    if (!room || rest === null) return
  }
}
/**
 * What the app's open page does for an account the app does not manage (src/lib/open-dating/chat-copies.ts `copyOwnChats`): the person's own
 * sign-in claims what waits, the app's own writer code (the same file the page and the server use) writes it into their chat Space, and reports.
 */
async function ownCopies(app, person) {
  const { openChatSpace, writeChatCopies, copyFailure } = await import('/code/apps/cherry-seed/supabase/functions/_shared/chat-copies.ts')
  const token = loginToken(app, person)
  const connection = person.connections?.[app.id]
  assert(connection, `${person.label} is not signed in at the home for ${app.name}`)
  const call = async (path, params, body) => {
    const answer = await connection.xrpc(path, body === undefined ? { query: params } : { body })
    if (!answer.ok) throw Object.assign(new Error('The home refused a chat copy'), { status: answer.status, code: answer.body?.error })
    return answer.body ?? {}
  }
  if ((await rpc(app, 'my_chat_copies_waiting', token)) !== true) return
  let opened = false
  for (let round = 0; round < 20; round += 1) {
    const claim = await rpc(app, 'claim_my_chat_copies', token)
    if (!claim) return
    let written = { done: [], refused: [], result: 'later' }
    if (claim.did === connection.did) {
      try {
        if (!opened) await openChatSpace(call, claim.did)
        opened = true
        written = await writeChatCopies(call, claim, Date.now() + 60_000)
      } catch (error) { written.result = copyFailure(error) }
    }
    await rpc(app, 'finish_my_chat_copies', token, { p_claim: claim.claim, p_done: written.done, p_refused: written.refused, p_result: written.result })
    assert.equal(written.result, 'ok', `${person.label}'s own copy in ${app.name} ended as "${written.result}"`)
  }
}
/** What the person sees in the app: the chats that are open and the ones that are only to be read. */
async function chatsOf(app, person) {
  const token = loginToken(app, person)
  return { open: await rpc(app, 'list_conversations', token), earlier: await rpc(app, 'list_earlier_chats', token) }
}
const readOpen = async (app, person, id) => (await rpc(app, 'read_messages', loginToken(app, person), { p_conversation_id: id })).messages ?? []
const textsOf = messages => messages.map(message => message.text).sort()
/** A person's attempt at something that must be refused: the refusal's words come back, and nothing was done. */
async function refused(run) {
  try { await run() } catch (error) { return String(error.message) }
  return null
}
/**
 * After a person chose their own password at the home, the first app can no longer open their account by itself ("Allow Cherishly again to keep
 * your profile and chats up to date"). Allowing again is the same sign-in at the home, and the app then goes on as with an account it does not
 * manage: its page reads and writes the chat Space with the person's own sign-in.
 */
async function allowAgain(app, person) {
  const connection = await signInAtHome(person, app)
  const delegation = await connection.xrpc('com.atproto.space.getDelegationToken', { query: { space: person.spaceUri } })
  assert(delegation.ok && delegation.body?.token, `The home gave ${person.label}'s browser no proof for the profile Space (HTTP ${delegation.status})`)
  const sharing = await connection.xrpc('com.atproto.space.getSpace', { query: { space: person.spaceUri } })
  const connected = await rpcFunction(app, 'odp-bind', person.token, { operation: 'connectAccount', delegationToken: delegation.body.token })
  assert(connected.ok && connected.did === person.did, `${app.name} did not accept ${person.label}'s account again (${JSON.stringify(connected).slice(0, 200)})`)
  person.clientIds = { ...person.clientIds, [app.id]: connected.clientId }
  const apps = new Set(sharing.body?.policy?.allowedApps ?? [])
  if (!apps.has(connected.clientId)) {
    const shared = await connection.xrpc('com.atproto.space.updateSpace', { body: { space: person.spaceUri, policy: { ...sharing.body.policy, allowedApps: [...apps, connected.clientId] } } })
    assert(shared.ok, `The home would not add ${app.name} to the sharing list again (HTTP ${shared.status})`)
  }
  return connection
}
/** What a person would be told about a chat that is only to be read, as one shape (names of fields, not their contents). */
const shapeOf = ({ earlier, read }) => JSON.stringify({
  chats: earlier.length, earlierFields: [...new Set(earlier.flatMap(chat => Object.keys(chat).filter(key => key !== 'last_message')))].sort(),
  chatFields: Object.keys(read.conversation).sort(), lines: read.messages.length, lineFields: [...new Set(read.messages.flatMap(line => Object.keys(line).filter(key => !['mine', 'person', 'person_id', 'speaker'].includes(key))))].sort() })
/**
 * Everyone in `order` signs in to the second app with the account they have and brings their chats in. Nothing of the chat opens for any
 * of them, none can write into one, neither sees the other in Browse, and a like to the other is refused. The other's profile is proven
 * to be in the app (found with the app's service key, only to learn its id), so that "not seen" is not just "not there".
 */
async function assertKeptApart(app, order, why, connects = order) {
  for (const who of order) if (connects.includes(who)) await connectExistingAccount(who, app)
  // Before any chat was read here (Cherishly PR 344): a person who has just connected is hidden and sees nobody, so already now
  // neither finds the other in Browse and a like is refused. Nothing but the connecting has happened yet.
  if (connects.length) {
    for (const [me, other] of [[order[0], order[1]], [order[1], order[0]]]) {
      const token = loginToken(app, me)
      assert.equal((await browse(app, token, other.headline)).length, 0, `${me.label} finds ${other.label} in ${app.name}'s Browse before the chats were read here (${why})`)
      const there = await api(app, `/rest/v1/listings?select=id&headline=eq.${encodeURIComponent(other.headline)}`, { key: app.serviceKey })
      assert(there.length >= 1, `${other.label}'s profile is not in ${app.name}, so "not seen before the reading" would prove nothing (${why})`)
      assert(await refused(() => rpc(app, 'send_like', token, { p_listing_id: there[0].id, p_reason: 'Hello before reading' })), `${me.label} could like ${other.label} in ${app.name} before the chats were read here (${why})`)
    }
  }
  for (const who of order) await bringIn(app, who)
  await syncHomes(app)
  for (const [me, other] of [[order[0], order[1]], [order[1], order[0]]]) {
    const token = loginToken(app, me)
    const state = await chatsOf(app, me)
    assert.equal(state.open.length, 0, `${me.label} has an open chat in ${app.name} (${why})`)
    assertNamesNothing(state, other, `${app.name}'s chat answers for ${me.label}`)
    for (const old of state.earlier) {
      assertNamesNothing(await rpc(app, 'read_earlier_chat', token, { p_chat_id: old.id }), other, `${app.name}'s earlier chat for ${me.label}`)
      const refusal = await refused(() => rpc(app, 'send_message', token, { p_conversation_id: old.id, p_text: 'Can you read this?' }))
      assert(refusal && /read.?only|only read/i.test(refusal), `${me.label} could write into an earlier chat (${refusal})`)
    }
    assert.equal((await browse(app, token, other.headline)).length, 0, `${me.label} sees ${other.label} in ${app.name}'s Browse (${why})`)
    const there = await api(app, `/rest/v1/listings?select=id&headline=eq.${encodeURIComponent(other.headline)}`, { key: app.serviceKey })
    assert(there.length >= 1, `${other.label}'s profile is not in ${app.name}, so "not seen" would prove nothing (${why})`)
    const like = await refused(() => rpc(app, 'send_like', token, { p_listing_id: there[0].id, p_reason: 'Hello again' }))
    assert(like, `${me.label} could like ${other.label} in ${app.name} (${why})`)
    assert.equal((await rpc(app, 'list_conversations', token)).length, 0, `${me.label} got a chat in ${app.name} after trying to like (${why})`)
  }
}
/** Today's block in an app (it exists); what it must also do in the accounts and in the other app is issue 330 and 332. */
async function block(app, blocker, other) {
  await rpc(app, 'block_household', blocker.token, { p_household_id: other.householdId })
}
// ---- leaving and deleting (issue 333): what the app's page does, step by step, with the person's own sign-in ----------

const asking = (app, person) => (operation, extra = {}) => rpcFunction(app, 'odp-managed', loginToken(app, person), { operation, ...extra })
const clientIdsOf = (app, person) => [...new Set([...homes.map(home => byHomeApp(home, app)), ...(person.clientIds?.[app.id] ? [person.clientIds[app.id]] : [])])]
const absent = answer => !answer.ok && ['SpaceNotFound', 'RepoNotFound'].includes(answer.body?.error)
/** Reads what the home says about a Space of the person's, as the person: the policy, or null when there is no such Space. */
async function spacePolicy(connection, space) {
  const answer = await connection.xrpc('com.atproto.space.getSpace', { query: { space } })
  if (absent(answer)) return null
  assert(answer.ok, `The home would not tell about ${space} (HTTP ${answer.status} ${answer.body?.error ?? ''})`)
  return answer.body.policy ?? {}
}
async function recordsOf(connection, space, did, collection) {
  const answer = await connection.xrpc('com.atproto.space.listRecords', { query: { space, repo: did, collection, limit: '100' } })
  if (absent(answer)) return []
  assert(answer.ok, `The home refused to list ${collection} (HTTP ${answer.status} ${answer.body?.error ?? ''})`)
  return answer.body.records ?? []
}
/** What the page asks first (`lookAtAccount`): where the member stands. */
async function lookAtAccount(app, person) {
  const ask = asking(app, person)
  const first = await ask('leave-look')
  return first.ok || first.code !== 'own_password' ? first : await ask('leave-look')
}
/** Issue 333, leaving: the app forgets the login, and profile and chats stay in the person's own account. Refused while a copy waits. */
async function leave(app, person) {
  const ask = asking(app, person)
  const seen = await lookAtAccount(app, person)
  assert(seen.ok, `${app.name} could not look at ${person.label}'s account (HTTP ${seen.status} ${seen.error ?? ''})`)
  assert(!(seen.waiting > 0), `copies_waiting: ${seen.waiting} copies still wait`)
  const left = await ask('leave')
  assert(left.ok, `${left.code ?? 'refused'}: ${left.error ?? `HTTP ${left.status}`}`)
  await rpc(app, 'leave_cherishly', loginToken(app, person))
}
/**
 * Issue 333, deleting everything, in the order of `deleteAccount` (src/lib/cherishly/api.ts): look, hold the copies, the person's own account is
 * cleared by their own sign-in (chats, backup readers, sharing, intimate Spaces, profile), `retire`, then the login (`delete_my_account`).
 */
async function deleteEverything(app, person) {
  const token = loginToken(app, person)
  const ask = asking(app, person)
  const seen = await lookAtAccount(app, person)
  assert(seen.ok, `${app.name} could not look at ${person.label}'s account (HTTP ${seen.status} ${seen.error ?? ''})`)
  const own = (seen.account === 'own' || seen.account === 'own_password') && seen.did
  if (own) {
    const connection = person.connections?.[app.id]
    assert(connection && connection.did === seen.did, `${person.label} has not allowed ${app.name} on this device`)
    assert.equal(await rpc(app, 'hold_my_chat_copies', token), true, 'The chats are being copied right now')
    const refuse = (answer, what) => { if (!answer.ok && !absent(answer)) throw new Error(`${what}: HTTP ${answer.status} ${answer.body?.error ?? ''}`) }
    const chats = chatSpaceUri(seen.did)
    if (await spacePolicy(connection, chats)) refuse(await connection.xrpc('com.atproto.space.deleteSpace', { body: { space: chats } }), 'deleting the chats')
    const readers = seen.readers ?? []
    const policy = await spacePolicy(connection, person.spaceUri)
    const ours = [...clientIdsOf(app, person), ...readers]
    if (policy && (policy.allowedApps ?? []).some(item => ours.includes(item)))
      refuse(await connection.xrpc('com.atproto.space.updateSpace', { body: { space: person.spaceUri, policy: { ...policy, allowedApps: policy.allowedApps.filter(item => !ours.includes(item)) } } }), 'stopping the sharing')
    for (const space of seen.ownSpaces ?? []) refuse(await connection.xrpc('com.atproto.space.deleteSpace', { body: { space } }), 'ending a Space')
    for (const collection of [`${NS}.listing`, `${NS}.profile`])
      for (const record of await recordsOf(connection, person.spaceUri, seen.did, collection))
        refuse(await connection.xrpc('com.atproto.space.deleteRecord', { body: { space: person.spaceUri, repo: seen.did, collection, rkey: record.rkey } }), 'deleting the profile')
  }
  const gone = await ask('retire')
  assert(gone.ok, `${app.name} would not retire ${person.label} (HTTP ${gone.status} ${gone.error ?? ''})`)
  assert.notEqual(gone.copyLeft, true, 'The backup copy of the profile and chats is still there')
  const again = await ask('retire')
  assert(again.ok && again.copyLeft !== true, `Doing it again was not harmless (HTTP ${again.status} ${again.error ?? ''})`)
  await rpc(app, 'delete_my_account', token)
  return { retire: gone }
}

/**
 * Two new people sign up in the first app, match and write; the app's writer copies the chat into both accounts, and the homes
 * are read (not the app's database) to see that each account holds the chat and nothing of the other person.
 */
async function chatPair(first, second, lines) {
  await joinApp(app1, first)
  await joinApp(app1, second)
  const conversation = await openChat(app1, first, second)
  await send(app1, first, conversation, lines[0])
  await send(app1, second, conversation, lines[1])
  const read = async () => {
    const out = []
    for (const who of [first, second]) out.push(await readChatSpace(managedReader(who, await ownerSession(app1, who.token))).catch(error => { readError = error.message; return { chats: [], messages: [] } }))
    return out
  }
  let readError = ''
  await drainCopies(app1, async () => { const copies = await read(); return copies.every(copy => copy.messages.length >= 3) || `${copies.map(copy => copy.messages.length).join(' and ')} of 3 messages${readError ? `; reading a home failed: ${readError}` : ''}` })
  const copies = await read()
  for (const [index, who] of [first, second].entries()) {
    assert.equal(copies[index].chats.length, 1, `${who.label}'s own account holds ${copies[index].chats.length} chats, not 1`)
    assertNamesNothing(copies[index], index ? first : second, `${who.label}'s chat Space at the home`)
    who.copy = copies[index].chats[0]
  }
  return conversation
}

// ---- the run ---------------------------------------------------------------------------------------------------

const person = (key, name, extra = {}) => ({
  key, name, label: `Example: ${name}`, email: `${key}-${randomBytes(4).toString('hex')}@example.test`,
  password: randomBytes(24).toString('base64url'), headline: `Example: ${name} likes quiet evenings`, openTo: ['dating'], ...extra,
})
const anouk = person('anouk', 'Anouk')
const bram = person('bram', 'Bram')
const cleo = person('cleo', 'Cleo')
const [dara, emil, fenna, gus, hugo, ines, jonas, kim, lars, mona, nils, olga, pia, quinn, ruth, sven, tilda, ulf, cora, dov, pim] = [['dara', 'Dara'], ['emil', 'Emil'], ['fenna', 'Fenna'], ['gus', 'Gus'], ['hugo', 'Hugo'], ['ines', 'Ines'], ['jonas', 'Jonas'], ['kim', 'Kim'], ['lars', 'Lars'], ['mona', 'Mona'], ['nils', 'Nils'], ['olga', 'Olga'], ['pia', 'Pia'], ['quinn', 'Quinn'], ['ruth', 'Ruth'], ['sven', 'Sven'], ['tilda', 'Tilda'], ['ulf', 'Ulf'], ['cora', 'Cora'], ['dov', 'Dov'], ['pim', 'Pim']].map(([key, name]) => person(key, name))
const CASE2 = ['Shall we meet by the water?', 'Yes, at noon.']
const OPENER = 'Hello from the lab, shall we talk?'
const FROM_SECOND = 'Written in City Walks, can you see it?'
let picture2 // what a person who is alone in the second app is shown (case 2), for case 3's comparison
const GREETING = ['Hello, the evening is yours if you want it.', 'Gladly. Where shall we sit?']

try {
  assert(homes.every(home => home.admin), 'Use the isolated demo launcher')
  await mail.listening
  await startRouting()
  installAuthoritySource()
  await waitFor('http://plc:3000/_health')
  await Promise.all(homes.map(home => waitFor(`${home.pds}/xrpc/_health`)))
  await Promise.all(homes.map(startAuthority))
  writeInstanceSettings()
  await waitForInstances()
  console.log(`Two Cherry Seed instances run on two homes: ${apps.map(app => `${app.name} on ${homeOf(app.defaultHome).name}`).join(', ')}.`)
  console.log('The steps (a step that is not built yet fails; the run then exits non-zero):')

  // Case 0: what the lab itself needs.
  await step('L1', 0, 'the mail catcher takes a home\'s mail', async () => {
    const since = Date.now()
    const account = await createAccount(homes[0], `probe${randomBytes(3).toString('hex')}`, randomBytes(18).toString('base64url'), (await homeRpc(homes[0], 'com.atproto.server.createInviteCode', {
      headers: { authorization: `Basic ${Buffer.from(`admin:${homes[0].admin}`).toString('base64')}` }, body: { useCount: 1 } })).code)
    await homeRpc(homes[0], 'com.atproto.server.requestPasswordReset', { body: { email: `${account.handle.split('.')[0]}-a@example.test` } })
    assert.match(await mail.codeFor(`${account.handle.split('.')[0]}-a@example.test`, { since }), /^[A-Z0-9]{5}-[A-Z0-9]{5}$/)
  })
  await step('L2', 0, 'the check for names finds a name, a DID and a link, and passes clean text, also a record that names its own owner', async () => {
    const stand = { name: 'Zora', label: 'Example: Zora', did: 'did:plc:zzzzzzzzzzzzzzzzzzzzzzzz', handle: 'zora.pds-a.odp.test', headline: 'Zora walks at dawn', householdId: 'hh_zora_1234', pictures: ['/storage/v1/object/public/zora-1.webp'] }
    const dirty = [{ text: 'Hi, Zora here' }, ['x', { did: stand.did }], `<a href="/profile/hh_zora_1234">`, { image: '/storage/v1/object/public/zora-1.webp' }, { uri: `at:space/${stand.did}/x/y` }, `https://x.test/@${stand.handle}`]
    for (const sample of dirty) assert.throws(() => assertNamesNothing(sample, stand), /shows .* of Example: Zora/, 'the check missed something it must find')
    assertNamesNothing({ text: 'Hello, the evening is yours', via: 'person', mine: false, speaker: 1 }, stand)
    assertNamesNothing('<p>Someone from Cherry Seed</p><p>You can read this chat.</p>', stand)
    assertNamesNothing({ uri: 'at:space/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/x/y', handle: 'other.pds-a.odp.test' }, stand)
  })
  await step('L3', 0, 'the chat commitment matches the ticket\'s test vector', async () => {
    assert.equal(commitment('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'), 'Nk51iyR6l0vGIT3RCErgNW4z5145I5UnBmSBIwr4KKM')
  })

  // Case 1: a chat begins in the first app and goes on in the second when both have signed in there.
  let conversation
  await step('1.1', 1, 'Anouk and Bram sign up in Cherry Seed, which opens their accounts at its home', async () => {
    await joinApp(app1, anouk)
    await joinApp(app1, bram)
    assert.notEqual(anouk.did, bram.did)
    assert.equal(anouk.home, homeOf('a'))
  })
  await step('1.2', 1, 'the accounts at the home carry the people\'s own emails (their way back in)', async () => {
    for (const who of [anouk, bram]) {
      const info = await homeRpc(who.home, 'com.atproto.admin.getAccountInfo', { headers: { authorization: `Basic ${Buffer.from(`admin:${who.home.admin}`).toString('base64')}` } }, { did: who.did })
      assert.equal(info.email?.toLowerCase(), who.email.toLowerCase(), `${who.label}'s account at the home does not carry the email the person gave the app`)
    }
  }, { needs: ['1.1'] })
  await step('1.3', 1, 'they like, match and write to each other in Cherry Seed', async () => {
    conversation = await openChat(app1, anouk, bram)
    await send(app1, anouk, conversation, GREETING[0])
    await send(app1, bram, conversation, GREETING[1])
    const texts = (await readMessages(app1, anouk, conversation)).map(message => message.text)
    assert(GREETING.every(text => texts.includes(text)), 'The chat does not hold both messages')
  }, { needs: ['1.1'] })
  // The chat of Anouk and Bram as the homes hold it: read from each home with the account's own session, never from the app's database.
  const copiesAtHomes = async () => {
    const out = {}
    for (const who of [anouk, bram]) {
      const session = await ownerSession(app1, who.token)
      out[who.key] = await readChatSpace(managedReader(who, session))
    }
    return out
  }
  const bothHold = copies => [anouk, bram].every(who => copies[who.key].messages.length >= 3) || `Anouk has ${copies.anouk.messages.length} and Bram ${copies.bram.messages.length} of the 3 messages`
  await step('1.4', 1, 'every message is also kept in both people\'s own accounts, and nothing there names the other person', async () => {
    let copies
    let readError = ''
    await drainCopies(app1, async () => { copies = await copiesAtHomes().catch(error => { readError = error.message; return { anouk: { messages: [] }, bram: { messages: [] } } }); const state = bothHold(copies); return state === true ? true : `${state}${readError ? `; reading a home failed: ${readError}` : ''}` })
    for (const [who, other] of [[anouk, bram], [bram, anouk]]) {
      const mine = copies[who.key]
      assert.equal(mine.chats.length, 1, `${who.label}'s own account holds ${mine.chats.length} chats, not 1`)
      assert.deepEqual(mine.messages.map(message => message.text).sort(), [OPENER, ...GREETING].sort(), `${who.label}'s own account does not hold exactly the three messages (the opening line and the two)`)
      assert.deepEqual(mine.messages.filter(message => message.mine).map(message => message.text).sort(), (who === anouk ? [OPENER, GREETING[0]] : [GREETING[1]]).sort(), 'The messages are not marked as the owner\'s own the right way round')
      assertNamesNothing(mine, other, `${who.label}'s chat Space at the home`)
    }
    // the two halves belong together: each side's commitment fits the other's secret and DID
    const [a1] = copies.anouk.chats, [b1] = copies.bram.chats
    assert(a1.mine && b1.mine, 'A chat copy has no secret of its own')
    assert.equal(a1.peer, commitment(b1.mine, bram.did), 'Anouk\'s half does not commit to Bram\'s')
    assert.equal(b1.peer, commitment(a1.mine, anouk.did), 'Bram\'s half does not commit to Anouk\'s')
    anouk.copy = a1; bram.copy = b1
  }, { needs: ['1.3'] })
  await step('1.5', 1, 'both people sign in to City Walks with the account they have (emailed code at the home)', async () => {
    await connectExistingAccount(anouk, app2)
    await connectExistingAccount(bram, app2)
  }, { needs: ['1.4'] })
  await step('1.6', 1, 'City Walks shows the same chat with name and profile, and both write on', async () => {
    await bringIn(app2, anouk); await bringIn(app2, bram)
    await syncHomes(app2)
    const ids = {}
    for (const me of [anouk, bram]) {
      const state = await chatsOf(app2, me)
      assert.equal(state.open.length, 1, `${me.label} has ${state.open.length} open chats in ${app2.name}, not 1`)
      assert.equal(state.earlier.length, 0, `${me.label} still has the same chat as one that is only to be read`)
      assert(state.open[0].other?.display_name, `${me.label}'s chat in ${app2.name} shows no name for the other side`)
      ids[me.key] = state.open[0].id
      assert.deepEqual(textsOf(await readOpen(app2, me, ids[me.key])), [OPENER, ...GREETING].sort(), `${me.label} does not read the whole history in ${app2.name}`)
    }
    // both write on: a new line sent in City Walks reaches the other, and is written into both accounts from there
    await rpc(app2, 'send_message', loginToken(app2, anouk), { p_conversation_id: ids.anouk, p_text: FROM_SECOND })
    assert(textsOf(await readOpen(app2, bram, ids.bram)).includes(FROM_SECOND), `The new line did not reach Bram in ${app2.name}`)
    await ownCopies(app2, anouk); await ownCopies(app2, bram)
    for (const [me, other] of [[anouk, bram], [bram, anouk]]) {
      const space = await readChatSpace(me.connections[app2.id])
      assert(space.messages.some(message => message.text === FROM_SECOND), `${me.label}'s own account does not hold the line sent in ${app2.name}`)
      assertNamesNothing(space, other, `${me.label}'s chat Space after the line written in ${app2.name}`)
    }
  }, { needs: ['1.5'] })
  await step('1.7', 1, 'Cherry Seed shows the new messages after they open it', async () => {
    for (const who of [anouk, bram]) { await allowAgain(app1, who); await bringIn(app1, who) }
    for (const me of [anouk, bram]) assert((await readMessages(app1, me, conversation)).map(message => message.text).includes(FROM_SECOND), `${me.label} does not read the line written in ${app2.name} in ${app1.name}`)
  }, { needs: ['1.6'] })

  // The home's side, real today: a person at the home with their own sign-in, a chat Space of their own, refusals.
  await step('H1', 0, 'the home\'s own sign-in: emailed code, own password, allow (a plain OAuth client, no browser)', async () => {
    const connection = await signInAtHome(anouk, app1)
    assert.equal(connection.did, anouk.did)
    assert(connection.scope.includes(CHAT_SPACE), 'The permission the home gave does not cover the chat Space')
    await signInAtHome(bram, app1)
  }, { needs: ['1.1'] })
  await step('H2', 0, 'with that permission a person reads their chat Space again and adds a private note of their own to the chat', async () => {
    const read = await readChatSpace(anouk.connection)
    assert.equal(read.chats.length, 1, 'Anouk\'s chat Space does not hold her chat')
    assert.equal(read.messages.length, 4)
    const { key, ...record } = read.chats[0]
    const noted = await anouk.connection.xrpc('com.atproto.space.putRecord', { body: { space: chatSpaceUri(anouk.did), repo: anouk.did, collection: CHAT, rkey: key, validate: false, record: { ...record, $type: CHAT, note: 'Lovely evening.', updatedAt: new Date().toISOString() } } })
    assert(noted.ok, `The home refused the person's own note (HTTP ${noted.status} ${noted.body?.error ?? ''} ${noted.body?.message ?? ''}; the record had the fields ${Object.keys(record).join(', ')})`)
    assert.equal((await readChatSpace(anouk.connection)).chats[0].note, 'Lovely evening.')
    assertNamesNothing(await readChatSpace(bram.connection), anouk, 'Bram\'s chat Space')
  }, { needs: ['1.4', 'H1'] })
  await step('H3', 0, 'refused: a write outside the permission, a read without sign-in, a read by the other person', async () => {
    const outside = await anouk.connection.xrpc('com.atproto.space.putRecord', { body: { space: chatSpaceUri(anouk.did), repo: anouk.did, collection: `${NS}.other`, rkey: 'self', record: { $type: `${NS}.other`, text: 'x' } } })
    assert([400, 403].includes(outside.status), `A write outside the permission was answered with HTTP ${outside.status}`)
    const list = { space: chatSpaceUri(anouk.did), repo: anouk.did, collection: CHAT }
    const anonymous = await fetch(xrpc(anouk.home.pds, 'com.atproto.space.listRecords', list), { signal: AbortSignal.timeout(10_000) })
    assert([400, 401, 403].includes(anonymous.status), `A read without sign-in was answered with HTTP ${anonymous.status}`)
    const other = await bram.connection.xrpc('com.atproto.space.listRecords', { query: list })
    assert([400, 401, 403].includes(other.status), `Bram reading Anouk's chats was answered with HTTP ${other.status}`)
  }, { needs: ['H2'] })
  await step('H4', 0, 'refused: another app (City Walks) gets no read credential for the chat Space, but does for a Space that names it', async () => {
    const grantFor = async space => {
      const keypair = await P256Keypair.create()
      const now = Math.floor(Date.now() / 1000)
      const encode = value => b64u(JSON.stringify(value))
      const input = `${encode({ typ: CLIENT_ATTESTATION_TYP, alg: 'ES256', kid: app2.jwk.kid })}.${encode({ iss: anouk.clientIds?.[app2.id] ?? byHomeApp(anouk.home, app2), sub: anouk.clientIds?.[app2.id] ?? byHomeApp(anouk.home, app2), aud: spaceHostAud(anouk.did), iat: now, exp: now + 60, jti: randomUUID() })}`
      const attestation = `${input}.${b64u(sign('sha256', Buffer.from(input), { key: app2.keys.privateKey, dsaEncoding: 'ieee-p1363' }))}`
      const response = await fetch(`${anouk.home.pds}/xrpc/com.atproto.space.authorizeSpaceSync`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ space, credentialKey: keypair.did(), clientAttestation: attestation }), signal: AbortSignal.timeout(15_000) })
      return { status: response.status, text: await response.text() }
    }
    // City Walks is on the profile's sharing list once the person connected it (step 1.5)
    const control = await grantFor(anouk.spaceUri)
    assert.equal(control.status, 200, `The control failed: City Walks should read the profile Space that names it, and got HTTP ${control.status} ${control.text.slice(0, 300)} (the app's client name on the sharing list: ${anouk.clientIds?.[app2.id]})`)
    const chats = await grantFor(chatSpaceUri(anouk.did))
    assert([400, 401, 403].includes(chats.status), `City Walks was answered with HTTP ${chats.status} for the chat Space`)
    assert(!/credential"/.test(chats.text), 'City Walks got a credential for the chat Space')
  }, { needs: ['H2', '1.5'] })

  // Case 2: only one of them signs in to the second app: the text only, nothing of the other person.
  await step('2.1', 2, 'Dara and Emil chat in Cherry Seed; the chat is kept in both accounts', async () => { await chatPair(dara, emil, CASE2) })
  await step('2.2', 2, 'only Dara signs in to City Walks with the account she has', async () => { await connectExistingAccount(dara, app2) }, { needs: ['2.1'] })
  await step('2.3', 2, 'City Walks shows the text, and neither page nor answer holds Emil', async () => {
    await bringIn(app2, dara)
    await syncHomes(app2)
    const token = loginToken(app2, dara)
    const state = await chatsOf(app2, dara)
    assert.equal(state.open.length, 0, 'Dara has an open chat in City Walks, though Emil is not there')
    assert.equal(state.earlier.length, 1, `Dara has ${state.earlier.length} earlier chats in City Walks, not 1`)
    const read = await rpc(app2, 'read_earlier_chat', token, { p_chat_id: state.earlier[0].id })
    assert.deepEqual(textsOf(read.messages), [OPENER, ...CASE2].sort(), 'Dara does not read the whole text in City Walks')
    assertNamesNothing({ state, read }, emil, "City Walks' answers for Dara")
    for (const path of ['/', '/chats']) await assertPageNamesNothing(`${app2.pageBase}${path}`, emil)
    assert.equal((await browse(app2, token, emil.headline)).length, 0, 'Dara sees Emil in City Walks')
    picture2 = { earlier: state.earlier, read }
  }, { needs: ['2.2'] })
  await step('2.4', 2, 'no way to write, no link, no profile for the other side in that chat', async () => {
    const token = loginToken(app2, dara)
    const [old] = await rpc(app2, 'list_earlier_chats', token)
    const refusal = await refused(() => rpc(app2, 'send_message', token, { p_conversation_id: old.id, p_text: 'Are you there?' }))
    assert(refusal && /read.?only|only read/i.test(refusal), `Dara could write into the earlier chat (${refusal})`)
    const read = await rpc(app2, 'read_earlier_chat', token, { p_chat_id: old.id })
    const allowedChat = new Set(['id', 'read_only', 'app', 'created_at', 'note'])
    const allowedLine = new Set(['id', 'mine', 'person_id', 'person', 'speaker', 'via', 'text', 'at'])
    for (const field of Object.keys(read.conversation)) assert(allowedChat.has(field), `The earlier chat carries a field "${field}" that is not part of a read-only chat`)
    for (const line of read.messages) for (const field of Object.keys(line)) assert(allowedLine.has(field), `A line of the earlier chat carries a field "${field}"`)
    assert.equal(read.conversation.read_only, true)
  }, { needs: ['2.3'] })
  await step('2.5', 2, 'when Emil signs in to City Walks later, the same chat opens for both', async () => {
    await connectExistingAccount(emil, app2)
    await bringIn(app2, emil)
    await bringIn(app2, dara)
    for (const me of [dara, emil]) {
      const state = await chatsOf(app2, me)
      assert.equal(state.open.length, 1, `${me.label} has ${state.open.length} open chats in City Walks after both signed in, not 1`)
      assert.equal(state.earlier.length, 0, `${me.label} still has the chat as one that is only to be read`)
      assert.deepEqual(textsOf(await readOpen(app2, me, state.open[0].id)), [OPENER, ...CASE2].sort(), `${me.label} does not read the whole chat in City Walks`)
    }
  }, { needs: ['2.4'] })

  // Case 3: blocks, in either app and in either order of signing in.
  await step('3.1', 3, 'Fenna and Gus chat in Cherry Seed; the chat is kept in both accounts', async () => { await chatPair(fenna, gus, ['Good morning to you.', 'Good morning, and thank you.']) })
  const blockedAndKeptApart = async (blocker, blocked) => {
    await block(app1, blocker, blocked)
    let held
    await drainCopies(app1, async () => {
      held = []
      for (const who of [blocker, blocked]) held.push((await readChatSpace(managedReader(who, await ownerSession(app1, who.token)))).chats[0])
      return (held[0]?.blocked === true && !held[0].mine) || 'the chat is not marked blocked yet'
    })
    assert.equal(held[0].blocked, true)
    assert(!held[0].mine, "The blocker's own secret is still in her account")
    // `own` is the commitment to the removed secret and the blocker's own DID: exactly what the other side holds as `peer`
    assert(typeof held[0].own === 'string' && held[0].own.length === 43, `The blocker's record has no "own" commitment (${held[0].own})`)
    assert.equal(held[0].own, held[1].peer, "The blocker's own commitment is not what the other side holds as peer")
    assertNamesNothing(held[0], blocked, "The blocker's blocked chat record")
  }
  await step('3.2', 3, 'Fenna blocks Gus in Cherry Seed; her own account then marks the chat blocked and holds no secret for it', async () => { await blockedAndKeptApart(fenna, gus) }, { needs: ['3.1'] })
  await step('3.3', 3, 'in City Walks, the blocked person first, nothing connects; Browse and likes keep them apart', async () => {
    await assertKeptApart(app2, [gus, fenna], 'Fenna blocked Gus; Gus signed in first')
  }, { needs: ['3.2'] })
  await step('3.4', 3, "the blocked person sees what they would see if the other were not there (case 2's picture)", async () => {
    assert(picture2, "case 2's picture was not made")
    const state = await chatsOf(app2, gus)
    const read = await rpc(app2, 'read_earlier_chat', loginToken(app2, gus), { p_chat_id: state.earlier[0].id })
    assert.equal(shapeOf({ earlier: state.earlier, read }), shapeOf(picture2), "Gus is shown another picture than a person whose chat partner is simply not there")
  }, { needs: ['3.3', '2.3'] })
  await step('3.5', 3, 'a half copied into a third account, a made-up half and a chat with "blocked" connect nothing', async () => {
    await joinApp(app1, cleo)
    const copy = (await readChatSpace(gus.connections[app2.id])).chats[0]
    const blockedCopy = (await readChatSpace(fenna.connections[app2.id])).chats[0]
    await connectExistingAccount(cleo, app2)
    const now = new Date().toISOString()
    const put = async (key, record) => {
      const answer = await cleo.connections[app2.id].xrpc('com.atproto.space.putRecord', { body: { space: chatSpaceUri(cleo.did), repo: cleo.did, collection: CHAT, rkey: key, validate: false, record: { $type: CHAT, createdAt: now, updatedAt: now, app: app1.name, kind: 'date', ...record } } })
      assert(answer.ok, `The home refused Cleo's own record (HTTP ${answer.status} ${answer.body?.error ?? ''})`)
    }
    await cleo.connections[app2.id].xrpc('com.atproto.space.createSpace', { body: { spaceType: CHAT_SPACE, skey: 'chats', policy: { $type: 'com.atproto.personalspace.policy' } } })
    await put(tid(), { mine: copy.mine, peer: copy.peer })                        // a half copied from Gus's account
    await put(tid(), { mine: newSecret(), peer: commitment(newSecret(), gus.did) })   // a half made up
    await put(tid(), { blocked: true, own: blockedCopy.own })                      // a blocked half that claims Fenna's commitment
    await bringIn(app2, cleo)
    const state = await chatsOf(app2, cleo)
    assert.equal(state.open.length, 0, `Cleo has ${state.open.length} open chats from halves that fit nobody`)
    for (const who of [gus, fenna]) assert.equal((await chatsOf(app2, who)).open.length, 0, `${who.label} got an open chat after Cleo handed in copies`)
  }, { needs: ['3.3'] })
  await step('3.6', 3, 'the blocker first: Nils blocks Olga in Cherry Seed; in City Walks nothing connects either', async () => {
    await chatPair(nils, olga, ['Hello again.', 'Hello to you.'])
    await blockedAndKeptApart(nils, olga)
    await assertKeptApart(app2, [nils, olga], 'Nils blocked Olga; Nils signed in first')
  })

  // Case 5: one person deletes everything, or leaves, in the first app; the other keeps the text, without a name.
  const CASE5 = ['Did you see the harbour lights?', 'I did, they were lovely.']
  await step('5.1', 5, 'Hugo and Ines chat in Cherry Seed; the chat is kept in both accounts', async () => { await chatPair(hugo, ines, CASE5) })
  await step('5.2', 5, 'Hugo deletes everything in Cherry Seed: look, hold the copies, clear his own account, retire, delete the login', async () => {
    await allowAgain(app1, hugo)
    const connection = hugo.connections[app1.id]
    assert(await spacePolicy(connection, chatSpaceUri(hugo.did)), "Hugo's chat Space is not there before he deletes")
    await deleteEverything(app1, hugo)
    assert.equal(await spacePolicy(connection, chatSpaceUri(hugo.did)), null, "Hugo's chat Space is still at his home")
    for (const collection of [`${NS}.profile`, `${NS}.listing`]) assert.equal((await recordsOf(connection, hugo.spaceUri, hugo.did, collection)).length, 0, `Hugo's ${collection} records are still at his home`)
    const policy = await spacePolicy(connection, hugo.spaceUri)
    assert(!(policy?.allowedApps ?? []).some(item => clientIdsOf(app1, hugo).includes(item)), `${app1.name} is still on Hugo's sharing list`)
    assert(await refused(() => api(app1, '/auth/v1/token?grant_type=password', { body: { email: hugo.email, password: hugo.password } })), "Hugo's login is still there")
    const repeated = await asking(app1, hugo)('retire')
    assert(!repeated.ok && repeated.status >= 400 && repeated.status < 500, `Doing it again after the login is gone answered HTTP ${repeated.status}`)
  }, { needs: ['5.1'] })
  await step('5.3', 5, 'Ines still reads the text, without a name, in both apps', async () => {
    for (const app of [app1, app2]) {
      if (app === app2) { await connectExistingAccount(ines, app2); await bringIn(app2, ines) }
      const token = loginToken(app, ines)
      const state = await chatsOf(app, ines)
      assert.equal(state.open.length, 0, `Ines has an open chat in ${app.name} though Hugo is gone`)
      assert.equal(state.earlier.length, 1, `Ines has ${state.earlier.length} earlier chats in ${app.name}, not 1`)
      const read = await rpc(app, 'read_earlier_chat', token, { p_chat_id: state.earlier[0].id })
      assert.deepEqual(textsOf(read.messages), [OPENER, ...CASE5].sort(), `Ines does not read the whole text in ${app.name}`)
      assertNamesNothing({ state, read }, hugo, `${app.name}'s answers for Ines`)
      for (const field of Object.keys(read.conversation)) assert(['id', 'read_only', 'app', 'created_at', 'note'].includes(field), `A field "${field}" in the earlier chat`)
      const refusal = await refused(() => rpc(app, 'send_message', token, { p_conversation_id: state.earlier[0].id, p_text: 'Are you there?' }))
      assert(refusal && /read.?only|only read/i.test(refusal), `Ines could write into the chat in ${app.name} (${refusal})`)
      assert.equal((await browse(app, token, hugo.headline)).length, 0, `Ines finds Hugo in ${app.name}'s Browse`)
    }
    await assertPageNamesNothing(`${app1.pageBase}/chats`, hugo)
  }, { needs: ['5.2'] })

  // 5b: leaving keeps profile and chats in the person's own account; refused while a copy waits.
  const CASE5B = ['Shall we try the new world?', 'Yes, tonight.']
  const ONE_MORE = 'One more thing before I go.'
  await step('5.4', 5, 'Ruth and Sven chat in Cherry Seed; the chat is kept in both accounts', async () => { await chatPair(ruth, sven, CASE5B) })
  await step('5.5', 5, 'Ruth cannot leave while a copy waits', async () => {
    await send(app1, sven, (await rpc(app1, 'list_conversations', ruth.token))[0].id, ONE_MORE)
    const seen = await lookAtAccount(app1, ruth)
    assert(seen.ok && seen.waiting > 0, `The app does not say that a copy waits (${JSON.stringify(seen).slice(0, 200)})`)
    assert.equal(seen.reason, 'copies_waiting')
    const left = await asking(app1, ruth)('leave')
    assert(!left.ok && left.code === 'copies_waiting', `Leaving while a copy waits answered HTTP ${left.status} ${left.code ?? ''}`)
    const direct = await refused(() => rpc(app1, 'leave_cherishly', ruth.token))
    assert(direct && /copies|waiting|not in your (own )?account/i.test(direct), `The login was ended though a copy waits (${direct})`)
    assert((await rpc(app1, 'my_account', ruth.token)).household_id, "Ruth's login lost its profile")
  }, { needs: ['5.4'] })
  await step('5.6', 5, 'Ruth leaves; profile and chats stay in her own account; Cherry Seed no longer shows her', async () => {
    const policyBefore = await spacePolicy(managedReader(ruth, await ownerSession(app1, ruth.token)), ruth.spaceUri)
    assert((policyBefore?.allowedApps ?? []).some(item => clientIdsOf(app1, ruth).includes(item)), `${app1.name} is not on Ruth's sharing list before she leaves`)
    await drainCopies(app1, async () => (await lookAtAccount(app1, ruth)).waiting === 0 || 'a copy still waits')
    await leave(app1, ruth)
    const connection = await connectExistingAccount(ruth, app2)   // she gets in with the code the home mails, from City Walks
    const space = await readChatSpace(connection)
    assert.deepEqual(space.messages.map(message => message.text).sort(), [OPENER, ...CASE5B, ONE_MORE].sort(), "Ruth's own account does not hold the whole chat")
    assert((await recordsOf(connection, ruth.spaceUri, ruth.did, `${NS}.profile`)).length >= 1, "Ruth's own account no longer holds her profile")
    await bringIn(app2, ruth)
    const state = await chatsOf(app2, ruth)
    assert.equal(state.earlier.length + state.open.length, 1, `Ruth reads ${state.earlier.length + state.open.length} chats in City Walks, not 1`)
    assert((await spacePolicy(connection, ruth.spaceUri)).allowedApps?.every(item => !clientIdsOf(app1, ruth).includes(item)), `${app1.name} is still on Ruth's sharing list (the list holds ${JSON.stringify((await spacePolicy(connection, ruth.spaceUri)).allowedApps)}; ${app1.name} is ${JSON.stringify(clientIdsOf(app1, ruth))})`)
    assert.equal((await browse(app1, sven.token, ruth.headline)).length, 0, `${app1.name} still shows Ruth's profile`)
    assert(await refused(() => api(app1, '/auth/v1/token?grant_type=password', { body: { email: ruth.email, password: ruth.password } })), "Ruth's login is still there")
  }, { needs: ['5.5'] })
  await step('5.7', 5, 'Sven sees what somebody who was blocked sees: the text, nothing of Ruth, no way to write', async () => {
    const view = async (me, other) => {
      const token = loginToken(app1, me)
      const state = await chatsOf(app1, me)
      const old = state.earlier[0] ?? state.open[0]
      const read = state.earlier[0] ? await rpc(app1, 'read_earlier_chat', token, { p_chat_id: old.id }) : null
      return { state, read, shape: JSON.stringify({ open: state.open.map(chat => ({ closed: chat.closed === true, fields: Object.keys(chat).sort() })), earlier: state.earlier.map(chat => Object.keys(chat).sort()),
        read: read && { conversation: Object.keys(read.conversation).sort(), lines: [...new Set(read.messages.map(line => Object.keys(line).filter(key => !['mine', 'person', 'person_id', 'speaker'].includes(key)).sort().join()))] },
        browse: (await browse(app1, token, other.headline)).length }) }
    }
    const left = await view(sven, ruth)
    assertNamesNothing(left, ruth, "Cherry Seed's answers for Sven")
    assert.deepEqual(textsOf(left.read?.messages ?? []), [OPENER, ...CASE5B, ONE_MORE].sort(), 'Sven does not read the whole text')
    const refusal = await refused(() => rpc(app1, 'send_message', loginToken(app1, sven), { p_conversation_id: left.state.earlier[0].id, p_text: 'Are you there?' }))
    assert(refusal && /read.?only|only read/i.test(refusal), `Sven could write into the chat (${refusal})`)
    const blocked = await view(gus, fenna)
    assert.equal(left.shape, blocked.shape, `Sven is shown another picture than a person who was blocked (Sven: ${left.shape}; blocked: ${blocked.shape})`)
  }, { needs: ['5.6', '3.2'] })
  await step('5.8', 5, 'Ruth comes back to Cherry Seed with the same account: the chat opens again for both', async () => {
    await connectExistingAccount(ruth, app1)
    await bringIn(app1, ruth); await bringIn(app1, sven)
    for (const me of [ruth, sven]) {
      const state = await chatsOf(app1, me)
      assert.equal(state.open.length, 1, `${me.label} has ${state.open.length} open chats in ${app1.name} after Ruth came back, not 1`)
      assert.deepEqual(textsOf(await readOpen(app1, me, state.open[0].id)), [OPENER, ...CASE5B, ONE_MORE].sort(), `${me.label} does not read the whole chat in ${app1.name}`)
    }
  }, { needs: ['5.7'] })
  await step('5.9', 5, 'Tilda blocked Ulf, leaves and comes back: the chat does not open, and neither finds the other in Browse', async () => {
    await chatPair(tilda, ulf, ['Good to see you.', 'Good to see you too.'])
    await blockedAndKeptApart(tilda, ulf)
    await drainCopies(app1, async () => (await lookAtAccount(app1, tilda)).waiting === 0 || 'a copy still waits')
    await leave(app1, tilda)
    await assertKeptApart(app1, [tilda, ulf], 'Tilda blocked Ulf, left and came back', [tilda])
  })

  // Case 6: a couple's chat follows the couple's account; one of the two leaves, and nothing in the chat says it was that person.
  const CORA_LINE = 'We love that idea.'
  const DOV_LINE = 'And we can bring a friend.'
  const PIM_LINE = 'Wonderful, see you there.'
  let dovKey
  await step('6.1', 6, 'Pim chats with Cora and Dov, a couple; the chat is kept in the couple\'s account, and Dov\'s line says who wrote it', async () => {
    await joinApp(app1, cora, { household: { kind: 'couple', me: { genders: ['Woman'] }, partners: [{ name: 'Dov', genders: ['Man'], age: 34 }] } })
    const [invite] = await rpc(app1, 'my_invites', cora.token)
    assert(invite?.token, 'The couple has no invitation for the partner')
    await api(app1, '/auth/v1/signup', { body: { email: dov.email, password: dov.password, data: { name: dov.name, age: 34, adult: true, consent: true } } })
    dov.token = (await api(app1, '/auth/v1/token?grant_type=password', { body: { email: dov.email, password: dov.password } })).access_token
    await rpc(app1, 'accept_invite', dov.token, { p_token: invite.token })
    await joinApp(app1, pim, { household: { kind: 'single', me: { genders: ['Woman'] }, partners: [] }, listing: { meet: ['couples'], open_to: ['meet_couple'], where: ['vrchat'], headline: pim.headline } })
    const conversation = await openChat(app1, pim, cora)
    await send(app1, cora, conversation, CORA_LINE)
    await send(app1, dov, conversation, DOV_LINE)
    await send(app1, pim, conversation, PIM_LINE)
    pim.conversation = conversation
    let space
    await drainCopies(app1, async () => {
      space = await readChatSpace(managedReader(cora, await ownerSession(app1, cora.token)))
      const other = await readChatSpace(managedReader(pim, await ownerSession(app1, pim.token)))
      return (space.messages.length >= 4 && other.messages.length >= 4) || 'the chat is not in both accounts yet'
    })
    dovKey = space.messages.find(message => message.text === DOV_LINE)?.person
    assert(dovKey, "The couple's account does not say who wrote Dov's line, so the later check would prove nothing")
  })
  await step('6.2', 6, 'Dov leaves Cherry Seed: his login goes, the couple stays', async () => {
    const gone = await asking(app1, dov)('intimate-retire')
    assert(gone.ok, `Dov's side of the profile was not retired (HTTP ${gone.status} ${gone.error ?? ''})`)
    await rpc(app1, 'delete_my_account', dov.token)
    assert(await refused(() => api(app1, '/auth/v1/token?grant_type=password', { body: { email: dov.email, password: dov.password } })), "Dov's login is still there")
    assert((await rpc(app1, 'my_account', cora.token)).household_id, "The couple's profile went with Dov")
  }, { needs: ['6.1'] })
  await step('6.3', 6, "the couple's chat is complete, and nothing in it says any more that Dov wrote a line", async () => {
    const lines = [OPENER, CORA_LINE, DOV_LINE, PIM_LINE].sort()
    // the app writes the changed lines into the couple's account again (a little later, like every copy)
    let space
    await drainCopies(app1, async () => {
      space = await readChatSpace(managedReader(cora, await ownerSession(app1, cora.token)))
      return !JSON.stringify(space).includes(dovKey) || "the couple's account still says who wrote the line"
    })
    assert.deepEqual(textsOf(space.messages), lines, "the couple's account lost lines of the chat")
    const open = await readOpen(app1, pim, pim.conversation)
    assert.deepEqual(textsOf(open), lines, 'Pim no longer reads the whole chat')
    const mine = await readOpen(app1, cora, (await rpc(app1, 'list_conversations', cora.token))[0].id)
    assert.deepEqual(textsOf(mine), lines, 'Cora no longer reads the whole chat')
    for (const [what, value] of [["the couple's chat Space", space], ["Pim's view of the chat", open], ["Cora's view of the chat", mine]]) {
      assert(!JSON.stringify(value).includes(dovKey), `${what} still says who wrote Dov's line (${dovKey})`)
      assertNamesNothing(value, dov, what)
    }
    assert.equal((await chatsOf(app1, pim)).open[0].other?.display_name?.includes('Dov') ?? false, false, "the couple's name in the chat list still names Dov")
  }, { needs: ['6.2'] })

  // Case 7: both people block each other in the first app; in the second app, in either order of signing in, nothing connects.
  await step('7.1', 7, 'Jonas and Kim chat in Cherry Seed; the chat is kept in both accounts', async () => { await chatPair(jonas, kim, ['See you at the bridge.', 'I will be there.']) })
  const bothBlocked = async (a, b) => {
    await block(app1, a, b)
    await block(app1, b, a)
    let held
    await drainCopies(app1, async () => {
      held = []
      for (const who of [a, b]) held.push((await readChatSpace(managedReader(who, await ownerSession(app1, who.token)))).chats[0])
      return held.every(chat => chat?.blocked === true && !chat.mine && typeof chat.own === 'string') || 'not both chats are marked blocked, with their own commitment, yet'
    })
    assert.notEqual(held[0].own, held[1].own, 'the two commitments are the same')
    for (const [chat, other] of [[held[0], b], [held[1], a]]) { assert.equal(chat.own.length, 43); assertNamesNothing(chat, other, 'A blocked chat record') }
  }
  await step('7.2', 7, 'both block each other in Cherry Seed; both accounts then mark the chat blocked and hold no secret for it, only the commitment `own`', async () => { await bothBlocked(jonas, kim) }, { needs: ['7.1'] })
  await step('7.3', 7, 'in City Walks (Jonas first) there is no chat, no like, and neither sees the other in Browse', async () => {
    await assertKeptApart(app2, [jonas, kim], 'both blocked; Jonas signed in first')
  }, { needs: ['7.2'] })
  await step('7.4', 7, 'in the other order (Quinn first) the same', async () => {
    await chatPair(pia, quinn, ['Nice to meet you.', 'Nice to meet you too.'])
    await bothBlocked(pia, quinn)
    await assertKeptApart(app2, [quinn, pia], 'both blocked; Quinn signed in first')
  })

  // Case 8: a chat that only says `ended` in one half does not open by itself in the second app; it can be read.
  await step('8.1', 8, 'Lars and Mona chat in Cherry Seed; the chat is kept in both accounts', async () => { await chatPair(lars, mona, ['Good evening.', 'Good evening to you.']) })
  await step('8.2', 8, "only Lars's half says the chat has ended", async () => {
    const connection = await signInAtHome(lars, app1)
    const { key, ...record } = (await readChatSpace(connection)).chats[0]
    const ended = await connection.xrpc('com.atproto.space.putRecord', { body: { space: chatSpaceUri(lars.did), repo: lars.did, collection: CHAT, rkey: key, validate: false, record: { ...record, $type: CHAT, ended: true, updatedAt: new Date().toISOString() } } })
    assert(ended.ok, `The home refused Lars's own change (HTTP ${ended.status} ${ended.body?.error ?? ''} ${ended.body?.message ?? ''})`)
    assert.equal((await readChatSpace(managedReader(mona, await ownerSession(app1, mona.token)))).chats[0].ended, undefined, "Mona's half must not say ended")
  }, { needs: ['8.1'] })
  await step('8.3', 8, 'in City Walks the chat does not open by itself, and it can be read', async () => {
    for (const who of [lars, mona]) { await connectExistingAccount(who, app2); await bringIn(app2, who) }
    for (const [me, other] of [[lars, mona], [mona, lars]]) {
      const token = loginToken(app2, me)
      const state = await chatsOf(app2, me)
      assert.equal(state.open.length, 0, `${me.label}'s chat opened in City Walks although one half says ended`)
      assert.equal(state.earlier.length, 1, `${me.label} has ${state.earlier.length} earlier chats in City Walks, not 1`)
      const read = await rpc(app2, 'read_earlier_chat', token, { p_chat_id: state.earlier[0].id })
      assert.deepEqual(textsOf(read.messages), [OPENER, 'Good evening.', 'Good evening to you.'].sort(), `${me.label} cannot read the whole chat`)
      assertNamesNothing({ state, read }, other, `City Walks' answers for ${me.label}`)
      const refusal = await refused(() => rpc(app2, 'send_message', token, { p_conversation_id: state.earlier[0].id, p_text: 'Hello?' }))
      assert(refusal && /read.?only|only read/i.test(refusal), `${me.label} could write into the ended chat (${refusal})`)
    }
  }, { needs: ['8.2'] })

  // Case 4: the first app is stopped (last, because it stays stopped).
  await step('4.1', 4, 'Cherry Seed is stopped', async () => { await stopApp(app1) })
  await step('4.2', 4, 'Anouk signs in to City Walks with an emailed code (Cherry Seed is down) and her account still holds the chat', async () => {
    const connection = await signInAtHome(anouk, app2)
    const read = await readChatSpace(connection)
    assert.deepEqual(read.messages.map(message => message.text).sort(), [OPENER, ...GREETING, FROM_SECOND].sort(), 'The chat is not in Anouk\'s own account')
    assertNamesNothing(read, bram, 'Anouk\'s chat Space at the home')
  }, { needs: ['4.1', '1.6'] })
  await step('4.3', 4, 'City Walks shows her the chat', async () => {
    await bringIn(app2, anouk)
    const state = await chatsOf(app2, anouk)
    assert.equal(state.open.length, 1, `Anouk has ${state.open.length} open chats in City Walks, not 1`)
    assert.deepEqual(textsOf(await readOpen(app2, anouk, state.open[0].id)), [OPENER, ...GREETING, FROM_SECOND].sort(), 'Anouk does not read the whole chat in City Walks')
  }, { needs: ['4.2'] })
} catch (error) {
  console.error(`The lab itself failed: ${error instanceof Error ? error.stack : error}`)
  results.push({ id: 'LAB', caseNo: 0, title: 'the lab', ok: false, why: String(error?.message ?? error) })
} finally {
  for (const child of children) child.kill()
  for (const listener of listeners) listener.close()
}

const cases = [
  [0, 'The lab, the mail catcher, the home\'s own sign-in, the chat Space and its refusals, and the checks'],
  [1, 'A chat begun in the first app goes on in the second, for both people'],
  [2, 'Only one signs in to the second app: the text, nothing of the other person'],
  [3, 'After a block, in either order, nothing connects'],
  [4, 'The first app is stopped: an emailed code opens the chat in the second'],
  [5, 'One deletes everything: the other keeps the text, without a name'],
  [6, 'A couple\'s chat follows the couple\'s account'],
  [7, 'Both blocked each other: in the second app, in either order, no chat, no like, no Browse'],
  [8, 'A chat that only says ended in one half does not open by itself in the second app, and can be read'],
]
console.log('\nThe cases:')
let bad = 0
for (const [number, title] of cases) {
  const mine = results.filter(item => item.caseNo === number)
  const first = mine.find(item => !item.ok)
  if (first || !mine.length) bad += 1
  console.log(`  case ${number}: ${first || !mine.length ? 'FAILED' : 'passed'}  ${title}${first ? `  (${first.id}: ${first.why})` : !mine.length ? '  (no step ran)' : ''}`)
}
if (bad) {
  console.error(`\n${bad} of ${cases.length} cases did not pass. Steps that wait for an app feature say "not built yet"; the run is not a pass until they are filled in.`)
  process.exitCode = 1
} else {
  console.log('\nAll cases passed.')
}
