import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createPrivateKey, randomBytes, randomUUID, sign } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { api, browse, eventually, householdAbout, link, ownerSession, signUp, syncHomes } from './app-client.mjs'
import { readInstance, renderEnv } from '../deploy/cherry-seed/lib.mjs'

// Use the same SDK as the pinned PDS image without installing anything into
// the isolated network. The image also provides Node's built-in SQLite.
const pdsPackage = fs.realpathSync('/app/services/pds/node_modules/@atproto/pds')
const requirePds = createRequire(path.join(pdsPackage, 'package.json'))
const loadSdk = name => import(pathToFileURL(requirePds.resolve(name)).href)
const { P256Keypair } = await loadSdk('@atproto/crypto')
const { jsonToLex } = await loadSdk('@atproto/lex-json')
const {
  CLIENT_ATTESTATION_TYP, createSpaceSigHeaders, encapsulate, formatMacRequest,
  RECORD_MAC_PROFILE, spaceHostAud, verifyRecord,
} = await loadSdk('@atproto/space')
const PROFILE = 'com.opendatingprotocol.profile'
const LISTING = 'com.opendatingprotocol.listing'
const SPACE = 'com.opendatingprotocol.datingSpace'
const LISTING_KEY = '3lnkwkpgsaa2x'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=', 'base64')
// Three Cherry Seed instances, each with its own backend, made by demo/run.sh. Their keys and tokens are read
// from the instances' env files; the apps' own servers sign with these same keys, so every read below is the
// read an app makes.
const apps = [
  { id: 'cherry-seed', defaultHome: 'a', purpose: 'dating' },
  { id: 'city-walks', defaultHome: 'a', purpose: 'walking' },
  { id: 'world-hangouts', defaultHome: 'b', purpose: 'hangouts' },
].map(app => {
  const stateFile = `/state/cherry-seed/${app.id}`
  const env = readInstance(stateFile)
  const jwk = JSON.parse(env.CS_APP_JWK)
  return {
    ...app,
    stateFile,
    env,
    name: env.CS_NAME,
    origin: `https://${app.id}.odp.test`,
    apiBase: `https://supabase-${app.id}.odp.test:8443`,
    pageBase: `http://${app.id}.odp.test:3000`,
    anonKey: env.ANON_KEY,
    serviceKey: env.SERVICE_ROLE_KEY,
    webhookToken: env.CS_WEBHOOK_TOKEN,
    jwk,
    keys: { privateKey: createPrivateKey({ key: jwk, format: 'jwk' }) },
    signups: new Map(),
  }
})
const homes = [
  { id: 'a', name: 'Open Dating Protocol', admin: process.env.ODP_DEMO_ADMIN_A, port: 31401, pdsPort: 31411 },
  { id: 'b', name: 'Open Meet', admin: process.env.ODP_DEMO_ADMIN_B, port: 31402, pdsPort: 31412 },
].map(home => ({
  ...home,
  hostname: `pds-${home.id}.odp.test`,
  pds: `https://pds-${home.id}.odp.test`,
  upstream: `pds-${home.id}`,
  accounts: `https://accounts-${home.id}.odp.test`,
  password: randomBytes(32).toString('base64url'),
  feedTokens: new Map(),
}))
const owners = [
  { label: 'Example: River', app: apps[0], about: 'An evening in the park.', openTo: ['dating', 'friendship'] },
  { label: 'Example: Rowan', app: apps[1], about: 'A walk through the city.', openTo: ['friendship'] },
  { label: 'Example: Ash', app: apps[2], about: 'A quiet virtual world.', openTo: ['friendship'] },
].map(owner => {
  const name = owner.label.split(' ').at(-1)
  return {
    ...owner,
    home: homes.find(home => home.id === owner.app.defaultHome),
    handle: name.toLowerCase(),
    headline: `${owner.label}: ${owner.about}`,
    email: `${name.toLowerCase()}-${randomBytes(4).toString('hex')}@example.test`,
    name,
    password: randomBytes(24).toString('base64url'),
  }
})
const stores = new Map(apps.map(app => [app.id, new Map()]))
const byHomeApp = (home, app) => `${home.accounts}/v1/apps/${app.id}/client-metadata.json`
const children = []
const listeners = []
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-demo-authorities-'))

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
    signal: AbortSignal.timeout(10_000),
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
async function listen(server, port, host) {
  listeners.push(server)
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve))
}
async function forward(request, response, target, port) {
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
      signal: AbortSignal.timeout(10_000),
    })
    const outputHeaders = new Headers(upstream.headers)
    for (const name of ['connection', 'transfer-encoding', 'content-length', 'content-encoding'])
      outputHeaders.delete(name)
    response.writeHead(upstream.status, Object.fromEntries(outputHeaders))
    response.end(Buffer.from(await upstream.arrayBuffer()))
  } catch (error) {
    if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'DemoProxyError', message: error.cause?.message ?? error.message }))
  }
}

async function startRouting() {
  const tls = {
    key: fs.readFileSync('/demo-tls/key.pem'),
    cert: fs.readFileSync('/demo-tls/cert.pem'),
  }
  await listen(https.createServer(tls, (request, response) => {
    const pds = homes.find(home => home.hostname === request.headers.host)
    if (pds) return forward(request, response, pds.upstream, 3000)
    const home = homes.find(item => request.headers.host === new URL(item.accounts).host)
    if (!home) return response.writeHead(404).end()
    return forward(request, response, '127.0.0.1', home.port)
  }), 443, '0.0.0.0')
  for (const home of homes) {
    await listen(http.createServer((req, res) => forward(req, res, home.upstream, 3000)),
      home.pdsPort, '127.0.0.1')
  }
  await listen(http.createServer((req, res) => forward(req, res, 'plc', 3000)), 31410, '127.0.0.1')
}

function installAuthoritySource() {
  fs.cpSync('/code/deploy/authority-service', scratch, {
    recursive: true, filter: filename => !filename.split(path.sep).includes('node_modules'),
  })
  const target = path.join(scratch, 'node_modules', '@atproto')
  fs.mkdirSync(target, { recursive: true })
  for (const name of ['crypto', 'space']) {
    const sdk = fs.realpathSync(path.resolve(pdsPackage, '..', name))
    fs.symlinkSync(sdk, path.join(target, name), 'dir')
  }
}

async function createAccount(home, name, password, inviteCode) {
  const recovery = await P256Keypair.create()
  const handle = `${name}.${home.hostname}`
  const session = await rpc(home, 'com.atproto.server.createAccount', { body: {
    handle, email: `${name}-${home.id}@example.test`, password, inviteCode, recoveryKey: recovery.did(),
  } })
  assert.match(session.did, /^did:plc:[a-z2-7]{24}$/)
  assert.equal(session.handle, handle)
  return session
}
async function newSpace(home, session, skey, policy) {
  const ready = await rpc(home, 'com.atproto.space.createSpace', {
    token: session.accessJwt, body: { spaceType: SPACE, skey, policy },
  })
  return ready.space
}
async function startAuthority(home) {
  const descriptor = await rpc(home, 'com.atproto.server.describeServer')
  assert.equal(descriptor.spacesAlpha, true)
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
    type: 'supabase-adult', name: app.name, origin: app.origin, url: app.apiBase,
    publicKey: app.anonKey, serviceKey: app.serviceKey,
    profilePublicJwk: { kty: app.jwk.kty, crv: app.jwk.crv, x: app.jwk.x, y: app.jwk.y, kid: app.jwk.kid },
    webhook: { url: `${app.apiBase}/functions/v1/odp-bind`, token: app.webhookToken },
  }]))
  const partnersPath = path.join(dir, 'partners.json')
  fs.writeFileSync(partnersPath, JSON.stringify(partners), { mode: 0o600 })
  const authorityProcess = spawn('node', [path.join(scratch, 'server.mjs')], {
    cwd: scratch, stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env,
      ODP_ADMISSION_PORT: String(home.port),
      ODP_PDS_URL: `http://127.0.0.1:${home.pdsPort}`,
      ODP_PUBLIC_PDS_URL: home.pds,
      ODP_ACCOUNTS_ORIGIN: home.accounts,
      ODP_HOME_APP_ID: home.id === 'a' ? apps[0].id : apps[2].id,
      ODP_SPACE_URI: home.admission,
      ODP_SPACE_AUTHORITY_DID: authority.did,
      ODP_SPACE_AUTHORITY_HANDLE: authority.handle,
      ODP_SPACE_AUTHORITY_PASSWORD: home.password,
      ODP_PARTNERS_FILE: partnersPath,
      ODP_ADMISSION_DB: dbPath,
      PDS_ADMIN_PASSWORD: home.admin,
      ODP_ALLOW_LOCAL_PLC: 'true',
      ODP_PLC_URL: 'http://127.0.0.1:31410',
    },
  })
  children.push(authorityProcess)
  await waitFor(`${home.accounts}/health`)
  const { data: registry } = await json(`${home.accounts}/v1/apps`)
  assert.deepEqual(registry.apps.map(app => app.clientId), apps.map(app => byHomeApp(home, app)))
  const { data: config } = await json(`${home.accounts}/v1/config`)
  assert.equal(config.homeAppId, home.id === 'a' ? apps[0].id : apps[2].id)
  for (const app of apps) {
    const tokenPath = path.join(dir, `${app.id}.token`)
    const reg = spawnSync('node', [path.join(scratch, 'register-client.mjs'), app.id, dbPath, tokenPath])
    assert.equal(reg.status, 0, reg.stderr?.toString())
    home.feedTokens.set(app.id, fs.readFileSync(tokenPath, 'utf8').trim())
  }
}

async function admissionRequest(owner, route, body) {
  return (await json(`${owner.home.accounts}${route}`, {
    token: owner.token, headers: { 'x-odp-client': owner.app.id }, body,
  })).data
}
async function delegation(owner) {
  return (await rpc(owner.home, 'com.atproto.space.getDelegationToken', {
    token: owner.session.accessJwt,
  }, { space: owner.home.admission })).token
}
async function publishDirectory(owner, allowed) {
  await admissionRequest(owner, '/v1/profile-directory', {
    mode: 'selected',
    appIds: allowed.filter(app => app !== owner.app).map(app => app.id),
    delegationToken: await delegation(owner),
  })
}
const policy = (home, allowed) => ({
  $type: 'com.atproto.memberspace.policy',
  publicRead: true,
  publicWrite: false,
  allowedApps: allowed.map(app => byHomeApp(home, app)),
})
const recordKey = (owner, collection, key) => ({
  space: owner.space, repo: owner.session.did, collection, rkey: key,
})
async function writeRecord(owner, session, collection, key, record) {
  return rpc(owner.home, 'com.atproto.space.putRecord', { token: session.accessJwt, body: {
    ...recordKey(owner, collection, key), validate: false, record,
  } })
}
// The member signs up with their own app, which opens their account and profile Space on the app's home. The
// profile and listing are then written with that account's session and shared with every app at the home.
async function createOwner(owner) {
  owner.token = await signUp(owner.app, owner)
  owner.session = await ownerSession(owner.app, owner.token)
  owner.space = owner.session.spaceUri
  assert.equal(owner.session.pdsUrl, owner.home.pds)
  assert.equal(owner.space, `at://${owner.session.did}/space/${SPACE}/profile`)
  const response = await fetch(xrpc(owner.home.pds, 'com.atproto.repo.uploadBlob'), {
    method: 'POST', headers: {
      authorization: `Bearer ${owner.session.accessJwt}`, 'content-type': 'image/png',
    }, body: png, signal: AbortSignal.timeout(10_000),
  })
  assert(response.ok, 'Fictional photo upload failed')
  const { blob } = await response.json()
  owner.profile = {
    $type: PROFILE, kind: 'single', displayName: owner.label, example: true, about: owner.about,
    people: [{ name: owner.name, memberKey: owner.handle, age: 30, genders: [{ value: 'Woman' }] }],
    images: [{ image: blob, kind: 'photo', alt: 'Fictional demo image' }],
  }
  owner.listing = {
    $type: LISTING, profile: `${owner.space}/${owner.session.did}/${PROFILE}/self`,
    headline: owner.headline, status: 'on', timing: { kind: 'open' }, example: true,
    meet: [{ value: 'Woman' }, { value: 'Man' }], openTo: owner.openTo.map(value => ({ value })), where: [{ value: 'vrchat' }],
  }
  await writeRecord(owner, owner.session, PROFILE, 'self', owner.profile)
  await writeRecord(owner, owner.session, LISTING, LISTING_KEY, owner.listing)
  await rpc(owner.home, 'com.atproto.space.updateSpace', { token: owner.session.accessJwt, body: {
    space: owner.space, policy: policy(owner.home, apps),
  } })
  await publishDirectory(owner, apps)
  owner.app.signups.set(owner.space, { did: owner.session.did, spaceUri: owner.space, home: owner.home })
}

function attestation(app, issuer, ownerDid) {
  const now = Math.floor(Date.now() / 1000)
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const input = `${encode({ typ: CLIENT_ATTESTATION_TYP, alg: 'ES256', kid: app.jwk.kid })}.${
    encode({ iss: issuer, sub: issuer, aud: spaceHostAud(ownerDid), iat: now, exp: now + 60, jti: randomUUID() })}`
  return `${input}.${sign('sha256', Buffer.from(input), {
    key: app.keys.privateKey, dsaEncoding: 'ieee-p1363',
  }).toString('base64url')}`
}
async function readGrant(app, entry) {
  const { data: document } = await json(`http://plc:3000/${entry.did}`)
  assert.equal(document.id, entry.did)
  const service = document.service.find(item => item.id.endsWith('#atproto_pds'))
  const kem = document.verificationMethod.find(item => item.id.endsWith('#atproto_kem'))
  assert(service && kem, 'Private PLC returned incomplete PDS identity')
  assert.equal(service.serviceEndpoint, entry.home.pds)
  const keypair = await P256Keypair.create()
  const issuer = byHomeApp(entry.home, app)
  const grant = await rpc(entry.home, 'com.atproto.space.authorizeSpaceSync', { body: {
    space: entry.spaceUri, credentialKey: keypair.did(),
    clientAttestation: attestation(app, issuer, entry.did),
  } })
  return { ...grant, keypair, kem: `did:key:${kem.publicKeyMultibase}` }
}
async function readHeaders(entry, grant) {
  return (await createSpaceSigHeaders({
    authorization: `Atproto-Space-Credential ${grant.credential}`,
    audience: entry.did, keypair: grant.keypair,
  })).headers
}
async function readRecord(entry, grant, collection, rkey) {
  const mac = await encapsulate(grant.kem)
  const headers = {
    ...(await readHeaders(entry, grant)), 'accept-signature': formatMacRequest(RECORD_MAC_PROFILE, mac.keyShare),
  }
  const { data, headers: returned } = await json(xrpc(entry.home.pds, 'com.atproto.space.getRecord', {
    space: entry.spaceUri, repo: entry.did, collection, rkey,
  }), { headers })
  await verifyRecord({ ...data, value: jsonToLex(data.value) }, {
    ...mac, headers: returned, uri: `${entry.spaceUri}/${entry.did}/${collection}/${rkey}`,
  })
  return data.value
}
async function readProfile(app, entry, grant) {
  const profile = await readRecord(entry, grant, PROFILE, 'self')
  const listing = await readRecord(entry, grant, LISTING, LISTING_KEY)
  assert.equal(profile.$type, PROFILE)
  assert.equal(profile.example, true)
  assert.equal(listing.$type, LISTING)
  assert.equal(listing.profile, `${entry.spaceUri}/${entry.did}/${PROFILE}/self`)
  const response = await fetch(xrpc(entry.home.pds, 'com.atproto.space.getBlob', {
    space: entry.spaceUri, repo: entry.did, cid: profile.images[0].image.ref.$link,
  }), { headers: await readHeaders(entry, grant), signal: AbortSignal.timeout(10_000) })
  assert(response.ok, 'Authorized fictional image read failed')
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), png)
  stores.get(app.id).set(entry.spaceUri, {
    profile, home: entry.home, profileId: entry.profileId,
  })
}
async function directory(home, app, after = 0) {
  const { data } = await json(`${home.accounts}/v1/profile-directory?${new URLSearchParams({ after })}`, {
    token: home.feedTokens.get(app.id),
  })
  assert.equal(data.clientId, app.id)
  return data
}

// Each instance's functions read their own home and every home as profile sources, so the apps find each other's
// members through the homes' directories, as separate apps on separate backends would.
function writeInstanceSettings() {
  for (const app of apps) {
    const home = homes.find(item => item.id === app.defaultHome)
    const feedToken = home.feedTokens.get(app.id)
    const settings = {
      CS_LAB_MODE: 'true',
      CS_FEED_TOKEN: feedToken,
      CS_HOMES: JSON.stringify({
        primary: 'local', defaultBackup: null,
        homes: [{
          id: 'local', name: home.name, pdsUrl: home.pds, handleDomain: home.hostname, backup: false,
          accountsUrl: home.accounts, spaceUri: home.admission, appJwk: app.jwk,
        }],
      }),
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

const viewer = app => owners.find(owner => owner.app === app)

try {
  assert(homes.every(home => home.admin), 'Use the isolated demo launcher')
  await startRouting()
  installAuthoritySource()
  await waitFor('http://plc:3000/_health')
  await Promise.all(homes.map(home => waitFor(`${home.pds}/xrpc/_health`)))
  await Promise.all(homes.map(startAuthority))
  assert.notEqual(homes[0].admission, homes[1].admission)
  writeInstanceSettings()
  await waitForInstances()
  console.log(`Three Cherry Seed instances run on two homes: ${apps.map(app => `${app.name} on ${homes.find(home => home.id === app.defaultHome).name}`).join(', ')}.`)
  for (const owner of owners) await createOwner(owner)

  const entries = new Map()
  const cursors = new Map()
  for (const app of apps) {
    const visible = new Map(app.signups)
    for (const home of homes) {
      const page = await directory(home, app)
      cursors.set(`${home.id}:${app.id}`, page.cursor)
      for (const item of page.events) {
        assert(!item.removed && item.did && item.spaceUri && item.profileId)
        visible.set(item.spaceUri, { ...item, home })
      }
    }
    assert.equal(visible.size, owners.length, `${app.name} must discover all profiles`)
    for (const entry of visible.values()) await readProfile(app, entry, await readGrant(app, entry))
    entries.set(app.id, visible)
    const results = [...stores.get(app.id).values()].map(row => `${row.profile.displayName} (${row.home.name})`)
    console.log(`${app.name} reads ${results.join(', ')}`)
  }

  // The same profiles, through the apps themselves: each app's own functions read the homes and its Browse lists them.
  for (const app of apps) await syncHomes(app)
  for (const owner of owners) {
    for (const app of apps.filter(item => item !== owner.app)) {
      const rows = await eventually(`${app.name} Browse`, () => browse(app, viewer(app).token, owner.headline),
        found => found.length === 1)
      assert.equal(rows.length, 1)
    }
  }
  for (const owner of owners) {
    for (const app of apps.filter(item => item !== owner.app)) {
      const row = await link(app, owner.session.did)
      assert(row?.active, `${app.name} must hold an active link to ${owner.label}`)
      assert.equal(row.source_home, owner.home.accounts, `${app.name} must have read ${owner.label} from ${owner.home.name}`)
    }
  }
  console.log('Each app\'s Browse lists the profiles of the other two apps, read from the homes that keep them.')
  for (const app of apps) {
    const page = await (await fetch(app.pageBase, { signal: AbortSignal.timeout(20_000) })).text()
    const accent = /"--accent":\s*"(#[0-9a-fA-F]+)"/.exec(fs.readFileSync(`/code/apps/cherry-seed/src/config/presets/${app.env.CS_LOOK}.ts`, 'utf8'))?.[1]
    assert(accent && page.toLowerCase().includes(accent.toLowerCase()), `${app.name} must serve its own look`)
    assert(page.includes(app.name), `${app.name} must serve its own name`)
    for (const other of apps.filter(item => item !== app)) assert(!page.includes(other.name), `${app.name} must not show ${other.name}`)
  }
  console.log('Each app serves its own name and look.')

  const [river] = owners
  const app2 = apps[1]
  const app2View = entries.get(app2.id).get(river.space)
  const readOnly = await readGrant(app2, app2View)
  const edit = { ...river.profile, about: 'A longer walk after sunset.' }
  const writeHeaders = await readHeaders(app2View, readOnly)
  await assert.rejects(() => rpc(river.home, 'com.atproto.space.putRecord', {
    headers: writeHeaders, body: { ...recordKey(river, PROFILE, 'self'), validate: false, record: edit },
  }), /HTTP (400|401|403)/, 'A read credential must not authorize a write')
  const separateSession = await ownerSession(river.app, river.token, 'session')
  assert.equal(separateSession.did, river.session.did)
  assert.notEqual(separateSession.accessJwt, river.session.accessJwt)
  await writeRecord(river, separateSession, PROFILE, 'self', edit)
  for (const app of apps) {
    const entry = entries.get(app.id).get(river.space)
    await readProfile(app, entry, await readGrant(app, entry))
    assert.equal(stores.get(app.id).get(river.space).profile.about, edit.about)
  }
  for (const app of apps.slice(1)) {
    await syncHomes(app)
    await eventually(`${app.name} database`, () => householdAbout(app, river.label), found => found.includes(edit.about))
  }
  console.log('River edited the profile through a separate authenticated owner session. All three apps read the edit.')

  const removedApp = apps[2]
  const removedEntry = entries.get(removedApp.id).get(river.space)
  await rpc(river.home, 'com.atproto.space.updateSpace', { token: separateSession.accessJwt, body: {
    space: river.space, policy: policy(river.home, apps.filter(app => app !== removedApp)),
  } })
  await publishDirectory(river, apps.filter(app => app !== removedApp))
  const away = await directory(river.home, removedApp, cursors.get(`${river.home.id}:${removedApp.id}`))
  assert(away.events.some(item => item.removed && item.profileId === removedEntry.profileId &&
    !item.did && !item.spaceUri), 'Directory must remove the revoked profile link')
  await assert.rejects(() => readGrant(removedApp, removedEntry), /HTTP (400|401|403)/,
    'The removed app must be denied a fresh read grant')
  assert(!(await directory(river.home, removedApp)).events.some(item => item.did === river.session.did))
  stores.get(removedApp.id).delete(river.space)
  for (const app of apps.slice(0, 2)) {
    const entry = entries.get(app.id).get(river.space)
    await readProfile(app, entry, await readGrant(app, entry))
    assert.equal(stores.get(app.id).get(river.space).profile.about, edit.about)
  }
  await syncHomes(removedApp)
  await eventually(`${removedApp.name} Browse`, () => browse(removedApp, viewer(removedApp).token, river.headline),
    found => found.length === 0)
  console.log('River revoked World Hangouts. Its directory link disappeared, the home denied a fresh credential and its Browse dropped the profile.')
} finally {
  for (const child of children) child.kill()
  for (const listener of listeners) listener.close()
}
