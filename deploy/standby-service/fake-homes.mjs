import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { P256Keypair, Secp256k1Keypair, verifySignature } from '@atproto/crypto'
import * as plcLib from '@did-plc/lib'
import { contentDigest } from './common.mjs'
import { keypairFromHex, updatePlc } from './plc.mjs'
import { chatSpace, ownerSpace } from './space-read.mjs'
import { newDeliveryKey, open } from './seal.mjs'
import { openStore, writeChats, writeCopy } from './store.mjs'

// Test help only: a small world on loopback for the takeover tests. It holds a PLC directory with real signed
// operations, the accounts service's app list, and a new home (a PDS) that answers as the real beta PDS does in
// everything a takeover touches: the defaults it adds to a stored Space policy, what a deactivated account may do,
// its handle rules, its error codes and its rate limits. All state is plain data in `world.state`, so a test can
// copy a world in the middle of a takeover (`fork`) and finish it in two ways. Everything in it is made up.

const { assureValidNextOp, createOp, formatDidDoc, getLastOpWithCid, normalizeOp } = plcLib
export const PUBLIC_PDS = 'https://standby.example'
export const OLD_PDS = 'https://primary.example'
export const APP_CLIENT = 'https://cherishly.example/client.json'
export const SHARED_CLIENT = 'https://city-walks.example/client.json'
const ADMIN = 'admin-password-for-tests'
const POLICY_TYPE = 'com.atproto.memberspace.policy'
const PNG = Buffer.from('a fictional picture')

const blobsIn = value => (value && typeof value === 'object' ? (value.$type === 'blob' ? [value.ref.$link] : Object.values(value).flatMap(blobsIn)) : [])
const refuse = (status, error, message = error, headers = {}) => { throw Object.assign(new Error(message), { status, error, headers }) }
const listen = async handler => {
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }) }
}
const bodyBytes = async req => { const parts = []; for await (const part of req) parts.push(part); return Buffer.concat(parts) }
const newKey = async () => {
  const key = await Secp256k1Keypair.create({ exportable: true })
  return { did: key.did(), hex: Buffer.from(await key.export()).toString('hex') }
}
const b32 = 'abcdefghijklmnopqrstuvwxyz234567'
export function rawCid(bytes) {
  let bits = 0, value = 0, out = 'b'
  for (const byte of Buffer.concat([Buffer.from([1, 0x55, 0x12, 0x20]), createHash('sha256').update(bytes).digest()])) {
    value = (value << 8) | byte
    for (bits += 8; bits >= 5; bits -= 5) out += b32[(value >> (bits - 5)) & 31]
    value &= 0xff
  }
  return bits ? out + b32[(value << (5 - bits)) & 31] : out
}
export const pictureCid = rawCid(PNG)

export const profileRecords = [
  { collection: 'com.opendatingprotocol.profile', rkey: 'self', value: { name: 'River', about: 'Likes long walks', photo: { $type: 'blob', ref: { $link: pictureCid }, mimeType: 'image/png', size: PNG.length } } },
  { collection: 'com.opendatingprotocol.preferences', rkey: 'self', value: { distance: 25 } },
]
export const chatRecords = [
  { collection: 'com.opendatingprotocol.chat', rkey: 'c1', value: { id: 'c1', with: 'Ash' } },
  { collection: 'com.opendatingprotocol.chatMessage', rkey: 'm1', value: { chat: 'c1', text: 'Hello' } },
  { collection: 'com.opendatingprotocol.chatMessage', rkey: 'm2', value: { chat: 'c1', text: 'Hello back' } },
]

// A new identity that lives on the old home, with the member's recovery key ranked over the standby's key.
export async function newState({ handle = 'river.primary.example' } = {}) {
  const [recovery, standby, primary, primaryRotation, homeRotation] = await Promise.all(Array.from({ length: 5 }, newKey))
  const kem = (await P256Keypair.create()).did()
  const { op, did } = await createOp({
    signingKey: primary.did, kemKey: kem, handle, pds: OLD_PDS, rotationKeys: [recovery.did, primaryRotation.did, standby.did], signer: await keypairFromHex(recovery.hex),
  })
  return {
    did, keys: { recovery, standby, primary, homeRotation }, ops: [{ operation: op, createdAt: Date.now() - 86400000 }],
    apps: [{ id: 'cherishly', clientId: APP_CLIENT }, { id: 'city-walks', clientId: SHARED_CLIENT }],
    // accounts: did -> { did, handle, email, password, active, signing, kem, blobs, repo, spaces: { space -> { policy, records } } }
    accounts: {}, leftoverStores: [], emails: [], handles: [], sessions: 0,
    probe: { state: 'down', attempts: 3 }, bypassKey: 'bypass-key-for-tests', limits: null, blobLimit: 16 * 1024 * 1024, requests: [], writes: [],
  }
}

export async function startWorld(state) {
  const world = { state, hook: null }
  const { did } = state
  const plcOps = () => Promise.all(state.ops.map(async ({ operation, createdAt }) => ({ did, operation, cid: (await getLastOpWithCid([operation])).cid, nullified: false, createdAt: new Date(createdAt) })))
  const plcEntry = () => {
    const { rotationKeys, verificationMethods, alsoKnownAs, services } = normalizeOp(state.ops.at(-1).operation)
    return { did, rotationKeys, verificationMethods, alsoKnownAs, services }
  }

  async function directory(req, url, bytes) {
    if (url.pathname === '/v1/apps') return { apps: state.apps }
    // The takeover's own check of the old home, answered here because the old home of this world is only a name.
    if (url.pathname === '/old-home') return state.probe
    const [, identity, ...rest] = decodeURIComponent(url.pathname.replace('/plc', '')).split('/')
    if (identity !== did) refuse(404, 'NotFound', `DID not registered: ${identity}`)
    if (req.method === 'POST') {
      const operation = JSON.parse(bytes.toString('utf8'))
      try { await assureValidNextOp(did, await plcOps(), operation, new Date()) } catch (error) { refuse(400, 'InvalidOperation', error.message) }
      state.ops.push({ operation, createdAt: Date.now() })
      return {}
    }
    if (!rest.length) return formatDidDoc(plcEntry())
    if (rest[0] === 'data') return plcEntry()
    if (rest[0] === 'log' && rest[1] === 'last') return state.ops.at(-1).operation
    refuse(404, 'NotFound')
  }

  // Points for writes in a Space, as the PDS counts them per account: 2 for a put (new record or not), 1 for a delete.
  // `state.limits` = { points left, refill, retryAfter in seconds }; without it nothing is limited.
  function spend(points, headers) {
    const { limits } = state
    if (!limits || headers['x-ratelimit-bypass'] === state.bypassKey) return
    if (limits.resetAt && Date.now() >= limits.resetAt) Object.assign(limits, { points: limits.refill, resetAt: null })
    if (points > limits.points) {
      limits.resetAt ??= Date.now() + limits.retryAfter * 1000
      refuse(429, 'RateLimitExceeded', 'Rate Limit Exceeded', { 'ratelimit-reset': String(Math.ceil(limits.resetAt / 1000)), 'ratelimit-remaining': '0' })
    }
    limits.points -= points
  }

  async function pds(req, url, bytes) {
    const method = url.pathname.replace('/xrpc/', '')
    const { headers } = req
    const type = headers['content-type'] ?? ''
    const body = type.startsWith('application/json') && bytes.length ? JSON.parse(bytes.toString('utf8')) : {}
    const admin = () => { if (headers.authorization !== `Basic ${Buffer.from(`admin:${ADMIN}`).toString('base64')}`) refuse(401, 'AuthenticationRequired', 'Wrong admin password') }
    const member = () => {
      const found = /^Bearer access-(did:plc:[a-z2-7]{24})$/.exec(headers.authorization ?? '')
      return state.accounts[found?.[1]] ?? refuse(401, 'AuthMissing', 'Authentication Required')
    }
    const activeMember = () => { const account = member(); if (!account.active) refuse(401, 'AccountDeactivated', 'Account is deactivated'); return account }
    const spaceOf = (account, name) => account.spaces[name] ?? refuse(400, 'SpaceNotFound', 'Space not found')
    const note = (account, name) => state.writes.push({ space: name, policy: structuredClone(spaceOf(account, name).policy) })

    switch (method) {
      case 'com.atproto.server.describeServer': return { did: 'did:web:standby.example', availableUserDomains: ['.standby.example'], inviteCodeRequired: true, blobUploadLimit: state.blobLimit }
      case 'com.atproto.server.createInviteCode': admin(); return { code: 'invite-1' }
      case 'com.atproto.admin.getAccountInfo': {
        admin()
        const account = state.accounts[url.searchParams.get('did')] ?? refuse(400, 'NotFound', 'Account not found')
        return { did: account.did, handle: account.handle, email: account.email, indexedAt: '2026-01-01T00:00:00.000Z', ...(account.active ? {} : { deactivatedAt: '2026-01-02T00:00:00.000Z' }) }
      }
      case 'com.atproto.admin.updateAccountPassword': admin(); if (state.accounts[body.did]) state.accounts[body.did].password = body.password; return {}
      case 'com.atproto.admin.deleteAccount':
        admin()
        delete state.accounts[body.did]
        state.leftoverStores = state.leftoverStores.filter(item => item !== body.did)
        return {}
      case 'com.atproto.server.createSession': {
        const account = state.accounts[body.identifier]
        if (!account || account.password !== body.password) refuse(401, 'AuthenticationRequired', 'Invalid identifier or password')
        if (account.signInCode) refuse(401, 'AuthFactorTokenRequired', 'A sign in code has been sent to your email address')
        state.sessions += 1
        return { accessJwt: `access-${account.did}`, refreshJwt: 'refresh', did: account.did, handle: account.handle, email: account.email, active: account.active, ...(account.active ? {} : { status: 'deactivated' }) }
      }
      case 'com.atproto.server.createAccount': {
        const [head, payload, signature] = (headers.authorization ?? '').replace('Bearer ', '').split('.')
        const claims = JSON.parse(Buffer.from(payload ?? 'e30', 'base64url').toString('utf8'))
        const signed = signature && await verifySignature(plcEntry().verificationMethods.atproto, Buffer.from(`${head}.${payload}`), Buffer.from(signature, 'base64url')).catch(() => false)
        if (!signed || claims.iss !== body.did || claims.lxm !== method || claims.aud !== 'did:web:standby.example') refuse(401, 'BadJwtSignature', 'jwt signature does not match jwt issuer')
        const label = body.handle.replace('.standby.example', '')
        if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label)) refuse(400, 'InvalidHandle', 'Input/handle must be a valid handle')
        if (label.length < 3) refuse(400, 'InvalidHandle', 'Handle too short')
        if (label.length > 18) refuse(400, 'InvalidHandle', 'Handle too long')
        if (state.handles.includes(body.handle)) refuse(400, 'InvalidRequest', `Handle already taken: ${body.handle}`)
        if (state.emails.includes(body.email)) refuse(400, 'InvalidRequest', `Email already taken: ${body.email}`)
        if (state.accounts[body.did] || state.leftoverStores.includes(body.did)) refuse(400, 'AlreadyExists', 'Repo already exists')
        const { handle, email, password } = body
        state.accounts[body.did] = { did: body.did, handle, email, password, active: false, signing: (await newKey()).did, kem: (await P256Keypair.create()).did(), blobs: [], repo: null, spaces: {} }
        return { accessJwt: `access-${body.did}`, refreshJwt: 'refresh', did: body.did, handle }
      }
      case 'com.atproto.repo.importRepo': member().repo = createHash('sha256').update(bytes).digest('hex'); return {}
      case 'com.atproto.repo.uploadBlob': {
        if (bytes.length > state.blobLimit) refuse(413, 'PayloadTooLarge', 'request entity too large')
        const cid = rawCid(bytes)
        member().blobs.push(cid)
        return { blob: { $type: 'blob', ref: { $link: cid }, mimeType: type, size: bytes.length } }
      }
      case 'com.atproto.identity.getRecommendedDidCredentials': {
        const account = member()
        return {
          rotationKeys: [state.keys.homeRotation.did], verificationMethods: { atproto: account.signing, atproto_kem: account.kem }, alsoKnownAs: [`at://${account.handle}`],
          services: { atproto_pds: { type: 'AtprotoPersonalDataServer', endpoint: PUBLIC_PDS } },
        }
      }
      case 'com.atproto.server.activateAccount': {
        const account = member()
        const entry = plcEntry()
        if (entry.services.atproto_pds.endpoint !== PUBLIC_PDS || entry.verificationMethods.atproto !== account.signing || !entry.rotationKeys.includes(state.keys.homeRotation.did)) {
          refuse(400, 'InvalidRequest', 'DID document does not match this account')
        }
        account.active = true
        return {}
      }
      case 'com.atproto.space.createSpace': {
        const account = activeMember()
        const name = `at:space/${account.did}/${body.spaceType}/${body.skey}`
        if (account.spaces[name]) refuse(400, 'SpaceAlreadyExists', 'Space already exists')
        account.spaces[name] = { policy: storedPolicy(body.policy), records: {} }
        return { space: name }
      }
      case 'com.atproto.space.getSpace': { const name = url.searchParams.get('space'); return { space: name, policy: spaceOf(member(), name).policy } }
      case 'com.atproto.space.updateSpace': { spaceOf(activeMember(), body.space).policy = storedPolicy(body.policy); return {} }
      case 'com.atproto.space.putRecord': {
        const account = activeMember()
        if (writtenByTheHome(body)) refuse(400, 'InvalidRequest', `Records in ${body.collection} are managed by the space`)
        const { records } = spaceOf(account, body.space)
        const key = `${body.collection}/${body.rkey}`
        spend(2, headers)
        // Only the archive may bring a record whose file is not there yet; a single record is refused.
        const missing = blobsIn(body.record).find(cid => !account.blobs.includes(cid))
        if (missing) refuse(400, 'BlobNotFound', `Could not find blob: ${missing}`)
        note(account, body.space)
        records[key] = { collection: body.collection, rkey: body.rkey, value: body.record }
        return {}
      }
      case 'com.atproto.space.deleteRecord': { spend(1, headers); delete spaceOf(activeMember(), body.space).records[`${body.collection}/${body.rkey}`]; return {} }
      case 'com.atproto.space.getRecord': {
        const query = url.searchParams
        return spaceOf(member(), query.get('space')).records[`${query.get('collection')}/${query.get('rkey')}`] ?? refuse(400, 'RecordNotFound', 'Could not locate record')
      }
      case 'com.atproto.space.listRecords': {
        const limit = Number(url.searchParams.get('limit') ?? 50)
        const all = Object.entries(spaceOf(member(), url.searchParams.get('space')).records).sort(([a], [b]) => (a < b ? -1 : 1))
        const rest = all.filter(([key]) => key > (url.searchParams.get('cursor') ?? ''))
        return { records: rest.slice(0, limit).map(([, record]) => record), ...(rest.length > limit ? { cursor: rest[limit - 1][0] } : {}) }
      }
      case 'com.atproto.space.importRepo': {
        // The archive of this world is the list of records as JSON. As in the real home it replaces everything there.
        const { space, records } = JSON.parse(bytes.toString('utf8'))
        const account = member()
        spaceOf(account, space).records = Object.fromEntries(records.filter(record => !writtenByTheHome(record)).map(record => [`${record.collection}/${record.rkey}`, record]))
        note(account, space)
        return {}
      }
      default: refuse(501, 'MethodNotImplemented', method)
    }
  }

  const serve = (name, handler) => listen(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    const bytes = await bodyBytes(req)
    const answer = (status, payload, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(payload)) }
    const method = url.pathname.replace('/xrpc/', '')
    state.requests.push({ to: name, method, verb: req.method, bypass: req.headers['x-ratelimit-bypass'] ?? null })
    try {
      // A test can answer a request in the home's place, or change the world between two requests.
      const early = await world.hook?.({ to: name, method, verb: req.method, bytes })
      if (early) return answer(early.status, early.body ?? {}, early.headers)
      answer(200, await handler(req, url, bytes))
    } catch (error) {
      if (!error.status) console.error(error)
      answer(error.status ?? 500, { error: error.error ?? 'InternalServerError', message: error.message }, error.headers)
    }
  })
  const [plc, home] = await Promise.all([serve('directory', directory), serve('home', pds)])
  return Object.assign(world, {
    did, entry: plcEntry, account: () => state.accounts[did],
    // What the member does with the recovery key, for example moving away to a third home.
    recover: async edit => updatePlc(`${plc.origin}/plc`, did, await keypairFromHex(state.keys.recovery.hex), edit),
    config: dataDir => ({
      dataDir, pds: home.origin, publicPds: PUBLIC_PDS, pdsHostname: 'standby.example', accountsOrigin: plc.origin, plcUrl: `${plc.origin}/plc`, adminPassword: ADMIN,
      keySecret: '', pollSeconds: 60, memberEmailDomain: 'members.invalid', minPrimaryDownMinutes: 30, maxCopyGapMinutes: 15, probeGapSeconds: 0, allowLocal: true,
    }),
    probe: async () => (await fetch(`${plc.origin}/old-home`)).json(),
    close: () => Promise.all([plc.close(), home.close()]),
  })
}

// A home writes these records itself, from the policy and the member list of a Space.
const writtenByTheHome = ({ collection }) => ['com.atproto.space.policy', 'com.atproto.memberspace.member'].includes(collection)
// The real home fills in what a policy leaves out, except `allowedApps`: left out it means "any app".
function storedPolicy({ $type, publicRead, publicWrite, allowedApps, publishPolicy, publishMembers }) {
  return { $type, publicRead: publicRead ?? false, publicWrite: publicWrite ?? false, ...(allowedApps ? { allowedApps } : {}), publishPolicy: publishPolicy ?? false, publishMembers: publishMembers ?? false }
}
export const homePolicy = allowedApps => storedPolicy({ $type: POLICY_TYPE, publicRead: allowedApps.length > 0, allowedApps })

// A standby with a complete, current copy of the member, whose old home went down an hour ago.
export async function startStandby({ state, dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-takeover-')), email = null, archives = true, row = {} } = {}) {
  state ??= await newState()
  const world = await startWorld(state)
  const { did } = state
  const fresh = !state.delivery
  state.delivery ??= newDeliveryKey()
  const store = openStore(dataDir)
  if (fresh) {
    const now = Date.now()
    store.insert({
      did, app_id: 'cherishly', status: 'active', rotation_key: `plain:${state.keys.standby.hex}`, rotation_did: state.keys.standby.did, recovery_key: state.keys.recovery.did,
      delivery_jwk: JSON.stringify(state.delivery.publicJwk), shared_apps: JSON.stringify(['city-walks']), handle: 'river.primary.example', primary_pds: OLD_PDS, created_at: 1,
      member_email: email && `plain:${email}`, last_rev: 'rev-1', last_synced_at: now - 90 * 60000, last_checked_at: now - 60000, last_ok_at: now - 61 * 60000,
      primary_down_since: now - 60 * 60000, chat_state: 'ok', chat_records: chatRecords.length, ...row,
    })
    const star = (space, records) => (archives ? Buffer.from(JSON.stringify({ space, records })) : null)
    const blobs = [{ cid: pictureCid, mime: 'image/png', size: PNG.length }]
    writeCopy(store.dir(did), {
      records: profileRecords, blobs: new Map([[pictureCid, PNG]]), repoCar: Buffer.from('a fictional public repository'), spaceStar: star(ownerSpace(did), profileRecords),
      manifest: { did, rev: 'rev-1', digest: contentDigest(profileRecords), blobs, syncedAt: now - 90 * 60000 },
    })
    writeChats(store.dir(did), { records: chatRecords, spaceStar: star(chatSpace(did), chatRecords), manifest: { rev: 'chat-rev-1', digest: contentDigest(chatRecords), syncedAt: now - 90 * 60000 } })
  }
  const ctx = { store, config: world.config(dataDir), probePrimary: world.probe }
  const close = async () => { await world.close(); try { store.db.close() } catch { /* closed by the test */ }; fs.rmSync(dataDir, { recursive: true, force: true }) }
  // The same moment once more: a second world and data folder that go on from here on their own.
  const fork = async () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-takeover-'))
    fs.cpSync(dataDir, copy, { recursive: true })
    return startStandby({ state: structuredClone(state), dataDir: copy })
  }
  return { world, state, did, store, ctx, dataDir, fork, close }
}

const byKey = records => [...records].sort((a, b) => (`${a.collection}/${a.rkey}` < `${b.collection}/${b.rkey}` ? -1 : 1))
export const heldRecords = (standby, space) => byKey(Object.values(standby.world.account()?.spaces[space]?.records ?? {}))

// Everything a finished takeover must have done, seen from outside: the identity, the account, both Spaces and what
// the app receives. Throws (through `assert`) at the first thing that is not right.
export function assertTakenOver(assert, standby, { handle = 'river.standby.example', records = profileRecords, blobs = [pictureCid], chats = chatRecords, allowedApps = [SHARED_CLIENT, APP_CLIENT] } = {}) {
  const { world, state, did, store } = standby
  const account = world.account()
  const entry = world.entry()
  assert.equal(entry.services.atproto_pds.endpoint, PUBLIC_PDS)
  assert.equal(entry.verificationMethods.atproto, account.signing)
  assert.equal(entry.rotationKeys[0], state.keys.recovery.did, 'the member keeps the first rank')
  assert.equal(entry.rotationKeys.at(-1), state.keys.homeRotation.did)
  assert.equal(new Set(entry.rotationKeys).size, entry.rotationKeys.length)
  assert.equal(account.active, true)
  assert.equal(account.repo, createHash('sha256').update('a fictional public repository').digest('hex'))
  assert.deepEqual([...new Set(account.blobs)], blobs)
  assert.deepEqual(heldRecords(standby, ownerSpace(did)), byKey(records))
  assert.deepEqual(account.spaces[ownerSpace(did)].policy, homePolicy(allowedApps))
  assert.deepEqual(heldRecords(standby, chatSpace(did)), byKey(chats))
  if (chats.length) assert.deepEqual(account.spaces[chatSpace(did)].policy, homePolicy([]))
  // No record was ever written while the Space was open to more apps than intended.
  for (const write of state.writes) assert.deepEqual(write.policy, homePolicy(write.space === chatSpace(did) ? [] : allowedApps))
  const row = store.get(did)
  assert.equal(row.status, 'taken-over')
  const result = JSON.parse(row.takeover_result)
  const credentials = JSON.parse(open(state.delivery.privateJwk, result.sealedCredentials, did).toString())
  assert.deepEqual([credentials.did, credentials.handle, credentials.pds], [did, handle, PUBLIC_PDS])
  assert.equal(credentials.password, account.password, 'the credentials for the app open the account')
  assert.equal(account.handle, handle)
  return result
}
