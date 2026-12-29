import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { P256Keypair } from '@atproto/crypto'
import { COMMIT_MAC_PROFILE, createCommitMacHeaders, decapsulate, parseMacRequest } from '@atproto/space'
import { checkMemberEmail, contentDigest, unwrapSecret } from './common.mjs'
import { createService } from './server.mjs'
import { chatSpace, newAttestationKey } from './space-read.mjs'
import { newDeliveryKey } from './seal.mjs'
import { copyDamage, destroyCopy, openStore, readChats, writeChats, writeCopy } from './store.mjs'
import { syncChatsLocked } from './sync.mjs'
import { restoreChats } from './takeover.mjs'
import { DatabaseSync } from 'node:sqlite'

// The chats part of the standby: the member's email at enrolment, the chat copy, and its restore at a takeover.
// Every home here is a small local stand-in; no chat text appears in any message the service makes.

const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const SECRET = 'SECRET-CHAT-TEXT-never-in-messages'
const KEY = 'k'.repeat(32)
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'odp-chats-'))
const close = server => new Promise(resolve => server.close(resolve))
const listen = async handler => {
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { server, origin: `http://127.0.0.1:${server.address().port}` }
}
const json = (res, status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
const bodyOf = async req => { const parts = []; for await (const part of req) parts.push(part); const text = Buffer.concat(parts).toString(); return text ? JSON.parse(text) : {} }
const messages = n => Array.from({ length: n }, (_, i) => ({ collection: 'com.opendatingprotocol.chatMessage', rkey: `m${String(i).padStart(5, '0')}`, value: { chat: 'c1', text: `${SECRET} ${i}`, mine: i % 2 === 0 } }))
const chatRecords = n => [{ collection: 'com.opendatingprotocol.chat', rkey: 'c1', value: { id: 'c1', note: SECRET } }, ...messages(n)]

test('the member email is checked, and never echoed in an error', () => {
  assert.equal(checkMemberEmail(undefined), null)
  assert.equal(checkMemberEmail(null), null)
  assert.equal(checkMemberEmail(''), null)
  assert.equal(checkMemberEmail(' river@example.test '), 'river@example.test')
  for (const bad of ['no-at-sign', 'a@b', 'two words@example.test', 'a@b.test, c@d.test', `${'x'.repeat(250)}@example.test`, 42, {}, 'a@b..test', '<a>@example.test']) {
    assert.throws(() => checkMemberEmail(bad), error => error.status === 400 && !String(error.message).includes('example.test'), String(bad))
  }
})

test('the store keeps the chat copy beside the profile copy, replaces it whole, and deletes it with the copy', () => {
  const dir = tmp()
  try {
    const target = path.join(dir, 'copy')
    writeCopy(target, { records: [{ collection: 'c', rkey: 'self', value: { a: 1 } }], blobs: new Map(), repoCar: null, manifest: { rev: '1', blobs: [] } })
    assert.equal(readChats(target), null)
    writeChats(target, { records: chatRecords(3), spaceStar: Buffer.from('star'), manifest: { rev: 'r1', digest: 'd' } })
    assert.equal(readChats(target).records.length, 4)
    // A new profile copy keeps the chat copy; a new chat copy replaces it whole.
    writeCopy(target, { records: [{ collection: 'c', rkey: 'self', value: { a: 2 } }], blobs: new Map(), repoCar: null, manifest: { rev: '2', blobs: [] } })
    assert.equal(readChats(target).records.length, 4)
    writeChats(target, { records: chatRecords(1), spaceStar: null, manifest: { rev: 'r2', digest: 'd2' } })
    const read = readChats(target)
    assert.equal(read.records.length, 2)
    assert.equal(read.starFile, null)
    const tally = destroyCopy(target)
    assert.equal(tally.chatRecords, 2)
    assert(!fs.existsSync(target))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('an older store without the new columns is upgraded and keeps its rows', () => {
  const dir = tmp()
  try {
    const old = new DatabaseSync(path.join(dir, 'standby.sqlite'))
    old.exec(`CREATE TABLE enrollments (did TEXT PRIMARY KEY, app_id TEXT NOT NULL, status TEXT NOT NULL, rotation_key TEXT NOT NULL, rotation_did TEXT NOT NULL,
      recovery_key TEXT NOT NULL, delivery_jwk TEXT NOT NULL, shared_apps TEXT NOT NULL DEFAULT '[]', handle TEXT, primary_pds TEXT, created_at INTEGER NOT NULL, activated_at INTEGER,
      last_rev TEXT, last_repo_rev TEXT, last_synced_at INTEGER, last_checked_at INTEGER, last_ok_at INTEGER, record_count INTEGER NOT NULL DEFAULT 0, blob_count INTEGER NOT NULL DEFAULT 0,
      byte_count INTEGER NOT NULL DEFAULT 0, digest TEXT, fail_count INTEGER NOT NULL DEFAULT 0, last_error TEXT, primary_down_since INTEGER, takeover_state TEXT, takeover_result TEXT);
      INSERT INTO enrollments (did, app_id, status, rotation_key, rotation_did, recovery_key, delivery_jwk, created_at) VALUES ('${did}','cherishly','active','x','y','z','{}',1);`)
    old.close()
    const store = openStore(dir)
    const row = store.get(did)
    assert.equal(row.member_email, null)
    assert.equal(row.chat_state, null)
    assert.equal(row.chat_records, 0)
    store.update(did, { chat_state: 'ok', member_email: 'v1:x' })
    store.db.close()
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('enrolment takes the member email, stores it encrypted, shows it nowhere, replaces and deletes it; no email works as before', async () => {
  const dir = tmp()
  const email = 'river.member@example.test'
  const recoveryKey = 'did:key:zRecovryKeyFrTheMemberAbc123456789'
  const world = await listen((req, res) => {
    if (req.url === `/plc/${did}`) return json(res, 200, { service: [{ id: '#atproto_pds', serviceEndpoint: 'https://primary.example' }], alsoKnownAs: ['at://river.primary.example'] })
    if (req.url === `/plc/${did}/data`) return json(res, 200, { rotationKeys: [recoveryKey], verificationMethods: { atproto: 'did:key:zS' } })
    if (req.url === '/v1/apps') return json(res, 200, { apps: [{ id: 'cherishly', clientId: 'https://cherishly.example/client.json' }] })
    json(res, 404, {})
  })
  const config = {
    port: 0, dataDir: dir, pds: 'http://127.0.0.1:1', publicPds: 'https://standby.example', pdsHostname: 'standby.example', accountsOrigin: world.origin, plcUrl: `${world.origin}/plc`,
    keySecret: KEY, pollSeconds: 3600, allowLocal: true, memberEmailDomain: 'members.invalid', attestationKey: newAttestationKey('t'),
  }
  const service = createService(config)
  const { store } = service.ctx
  const token = 'app-token-1'
  store.db.prepare('INSERT INTO apps (id, token_hash) VALUES (?, ?)').run('cherishly', createHash('sha256').update(token).digest('hex'))
  await new Promise(resolve => service.server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${service.server.address().port}/v1/standby`
  const call = async (method, route, body) => {
    const response = await fetch(`${base}${route}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await response.text()
    return { status: response.status, text, body: text ? JSON.parse(text) : undefined }
  }
  const begin = extra => call('POST', '/enrollments/begin', { did, recoveryKey, deliveryKey: newDeliveryKey().publicJwk, sharedAppIds: ['cherishly'], ...extra })
  try {
    // without an email: exactly as before
    const first = await begin({}); assert.equal(first.status, 200, first.text)
    assert.equal(store.get(did).member_email, null)
    assert.equal((await call('GET', `/enrollments/${did}`)).body.memberEmail, false)
    // a bad address is refused and not repeated; the enrolment stays as it was
    const bad = await begin({ memberEmail: 'not an address' })
    assert.equal(bad.status, 400)
    assert(!bad.text.includes('not an address'))
    // with an email (a pending enrolment of the same app may be started again)
    assert.equal((await begin({ memberEmail: email })).status, 200)
    const stored = store.get(did).member_email
    assert(stored.startsWith('v1:') && !stored.includes(email) && !stored.includes('example.test'))
    assert.equal(unwrapSecret(KEY, stored), email)
    const status = await call('GET', `/enrollments/${did}`)
    assert.equal(status.body.memberEmail, true)
    assert(!status.text.includes('example.test') && !status.text.includes('river.member'))
    // the database file holds no readable copy of the address
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    for (const file of fs.readdirSync(dir).filter(name => name.startsWith('standby.sqlite'))) assert(!fs.readFileSync(path.join(dir, file)).includes(email), file)
    // a later call replaces it, leaves the app list alone, and null deletes it
    const replaced = await call('PUT', `/enrollments/${did}/settings`, { memberEmail: 'second@example.test' })
    assert.equal(replaced.status, 200)
    assert(!replaced.text.includes('second@'))
    assert.equal(unwrapSecret(KEY, store.get(did).member_email), 'second@example.test')
    assert.equal(store.get(did).shared_apps, '["cherishly"]')
    assert.equal((await call('PUT', `/enrollments/${did}/settings`, { sharedAppIds: ['cherishly', 'city-walks'] })).status, 200)
    assert.equal(unwrapSecret(KEY, store.get(did).member_email), 'second@example.test')
    assert.equal((await call('PUT', `/enrollments/${did}/settings`, { memberEmail: 'broken' })).status, 400)
    assert.equal((await call('PUT', `/enrollments/${did}/settings`, {})).status, 400)
    assert.equal((await call('PUT', `/enrollments/${did}/settings`, { dropChats: true })).status, 200)
    assert.equal((await call('GET', `/enrollments/${did}`)).body.chat.state, 'none')
    assert.equal((await call('PUT', `/enrollments/${did}/settings`, { memberEmail: null })).status, 200)
    assert.equal(store.get(did).member_email, null)
    // deleting the enrolment deletes the address with the row
    assert.equal((await begin({ memberEmail: email })).status, 200)
    store.remove(did)
    assert.equal(store.get(did), undefined)
  } finally {
    await close(service.server); await close(world.server)
    store.db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// A stand-in for the member's home: the chat Space with a policy (who may read it), paged records, a revision.
async function fakeHome({ spaces }) {
  const kem = await P256Keypair.create()
  const home = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    const method = url.pathname.replace('/xrpc/com.atproto.space.', '')
    const space = url.searchParams.get('space') ?? (req.method === 'POST' ? (await bodyOf(req)).space : null)
    const state = spaces[space]
    if (method === 'authorizeSpaceSync') return state?.readable ? json(res, 200, { credential: 'credential' }) : json(res, 400, { error: 'NotAllowed', message: 'no' })
    if (!state) return json(res, 404, {})
    if (method === 'getLatestCommit') {
      // The home's answer for a Space nobody has written to yet.
      if (state.rev == null) return json(res, 400, { error: state.revError ?? 'RepoNotFound', message: 'Could not find repo for space' })
      const request = parseMacRequest(req.headers['accept-signature'], COMMIT_MAC_PROFILE)
      const data = Buffer.from('fictional Space state')
      const commit = { space, repo: did, ver: 1, rev: String(state.rev), data }
      const { headers } = createCommitMacHeaders(commit, { ...request, sharedSecret: decapsulate(kem, request.keyShare) })
      for (const [name, value] of Object.entries(headers)) res.setHeader(name, value)
      return json(res, 200, { commit: { ...commit, data: { $bytes: data.toString('base64') } } })
    }
    if (method === 'listRecords') {
      state.listCalls = (state.listCalls ?? 0) + 1
      if (state.failAfterPages != null && state.listCalls > state.failAfterPages) return json(res, 500, { error: 'InternalServerError', message: SECRET })
      if (state.changeWhileReading) state.rev += 1
      const start = Number(url.searchParams.get('cursor') ?? 0)
      const page = state.records.slice(start, start + 100)
      return json(res, 200, { records: page, ...(start + 100 < state.records.length ? { cursor: String(start + 100) } : {}) })
    }
    json(res, 404, {})
  })
  const doc = { service: [{ id: '#atproto_pds', serviceEndpoint: home.origin }], verificationMethod: [{ id: `${did}#atproto_kem`, publicKeyMultibase: kem.did().slice('did:key:'.length) }] }
  return { ...home, doc, pds: home.origin }
}
function syncContext(dir) {
  const store = openStore(dir)
  store.insert({ did, app_id: 'cherishly', status: 'active', rotation_key: 'x', rotation_did: 'y', recovery_key: 'z', delivery_jwk: '{}', created_at: 1 })
  writeCopy(store.dir(did), { records: [], blobs: new Map(), repoCar: null, manifest: { rev: '1', blobs: [] } })
  return { store, ctx: { store, config: { allowLocal: true, accountsOrigin: 'https://accounts.example', attestationKey: newAttestationKey('t') } } }
}

test('chat copy: complete across pages, unchanged until the Space moves, failure keeps the last complete copy', async () => {
  const dir = tmp()
  const records = chatRecords(250)
  const spaces = { [chatSpace(did)]: { readable: true, rev: 1, records } }
  const home = await fakeHome({ spaces })
  const { store, ctx } = syncContext(dir)
  try {
    const first = await syncChatsLocked(ctx, did, { doc: home.doc, pds: home.pds, force: false })
    assert.deepEqual([first.state, first.records], ['ok', 251])
    const row = store.get(did)
    assert.deepEqual([row.chat_state, row.chat_records, row.chat_digest, row.chat_rev], ['ok', 251, contentDigest(records), '1'])
    assert.deepEqual(readChats(store.dir(did)).records, records)
    // nothing moved: no new read
    const calls = spaces[chatSpace(did)].listCalls
    assert.equal((await syncChatsLocked(ctx, did, { doc: home.doc, pds: home.pds, force: false })).changed, false)
    assert.equal(spaces[chatSpace(did)].listCalls, calls)
    // damaged on the disk: read again although nothing moved
    fs.writeFileSync(path.join(store.dir(did), 'chats', 'records.json'), '')
    assert.equal((await syncChatsLocked(ctx, did, { doc: home.doc, pds: home.pds, force: false, damage: copyDamage(store.dir(did)) })).changed, true)
    assert.deepEqual(readChats(store.dir(did)).records, records)
    // the Space moved, and the home fails half-way through reading it: the old complete copy stays, the failure is visible
    spaces[chatSpace(did)].records = chatRecords(400)
    spaces[chatSpace(did)].rev = 2
    spaces[chatSpace(did)].failAfterPages = spaces[chatSpace(did)].listCalls + 1
    assert.equal((await syncChatsLocked(ctx, did, { doc: home.doc, pds: home.pds, force: false })).state, 'failed')
    const failed = store.get(did)
    assert.deepEqual([failed.chat_state, failed.chat_records, failed.chat_digest], ['failed', 251, contentDigest(records)])
    assert.match(failed.chat_error, /Chat copy failed/)
    assert(!JSON.stringify(failed).includes(SECRET))
    assert.equal(readChats(store.dir(did)).records.length, 251)
    assert.equal(failed.last_error, null, 'the profile copy is not marked failed')
    // the home recovers: the next read replaces the copy whole
    spaces[chatSpace(did)].failAfterPages = null
    assert.deepEqual((await syncChatsLocked(ctx, did, { doc: home.doc, pds: home.pds, force: false })).records, 401)
    assert.deepEqual([store.get(did).chat_state, store.get(did).chat_records, store.get(did).chat_error], ['ok', 401, null])
    // a Space that keeps changing under the read is never reported complete
    spaces[chatSpace(did)].changeWhileReading = true
    assert.equal((await syncChatsLocked(ctx, did, { doc: home.doc, pds: home.pds, force: true })).state, 'failed')
    assert.match(store.get(did).chat_error, /kept changing/)
    assert.equal(store.get(did).chat_records, 401)
  } finally { await close(home.server); store.db.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})

test('chat copy: an account without a readable chat Space is fine, and losing the right to read it shows as a failure', async () => {
  const dir = tmp()
  const spaces = { [chatSpace(did)]: { readable: false, rev: 1, records: chatRecords(2) } }
  const home = await fakeHome({ spaces })
  const { store, ctx } = syncContext(dir)
  try {
    assert.equal((await syncChatsLocked(ctx, did, { doc: home.doc, pds: home.pds })).state, 'none')
    assert.deepEqual([store.get(did).chat_state, store.get(did).chat_records], ['none', 0])
    assert.equal(readChats(store.dir(did)), null)
    spaces[chatSpace(did)].readable = true
    assert.equal((await syncChatsLocked(ctx, did, { doc: home.doc, pds: home.pds })).state, 'ok')
    spaces[chatSpace(did)].readable = false
    for (let poll = 0; poll < 2; poll += 1) {
      assert.equal((await syncChatsLocked(ctx, did, { doc: home.doc, pds: home.pds })).state, 'failed')
      assert.equal(store.get(did).chat_records, 3, 'the last complete copy is still described')
      assert(readChats(store.dir(did)))
    }
    spaces[chatSpace(did)].readable = true
    assert.deepEqual(await syncChatsLocked(ctx, did, { doc: home.doc, pds: home.pds }), { state: 'ok', changed: false })
    assert.equal(store.get(did).chat_state, 'ok')
  } finally { await close(home.server); store.db.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})

test('chat copy: a chat Space nobody has written to yet is empty, not a failure', async () => {
  const dir = tmp()
  const space = { readable: true, rev: null, records: [] }
  const home = await fakeHome({ spaces: { [chatSpace(did)]: space } })
  const { store, ctx } = syncContext(dir)
  const sync = async () => (await syncChatsLocked(ctx, did, { doc: home.doc, pds: home.pds })).state
  try {
    for (let poll = 0; poll < 2; poll += 1) {
      assert.equal(await sync(), 'ok')
      const row = store.get(did)
      assert.deepEqual([row.chat_state, row.chat_records, row.chat_digest, row.chat_error], ['ok', 0, contentDigest([]), null])
      assert.equal(readChats(store.dir(did)), null)
    }
    // Any other reason for a missing revision still counts as a failure, and so do records without one.
    space.revError = 'RepoDeactivated'
    assert.equal(await sync(), 'failed')
    delete space.revError
    space.records = chatRecords(1)
    assert.equal(await sync(), 'failed')
    // The first message arrives.
    space.rev = 1
    assert.equal(await sync(), 'ok')
    assert.equal(readChats(store.dir(did)).records.length, 2)
    // A home that knows nothing of the chats any more never takes the copy away.
    Object.assign(space, { rev: null, records: [] })
    assert.equal(await sync(), 'failed')
    assert.equal(readChats(store.dir(did)).records.length, 2)
  } finally { await close(home.server); store.db.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})

// A stand-in for the new home that holds the restored Space.
async function fakeNewHome({ dropOne = false } = {}) {
  const state = { created: [], records: new Map(), puts: 0 }
  const home = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    const method = url.pathname.replace('/xrpc/com.atproto.space.', '')
    if (method === 'createSpace') {
      const body = await bodyOf(req)
      if (state.created.length) return json(res, 400, { error: 'SpaceAlreadyExists', message: 'Space already exists' })
      state.created.push(body)
      return json(res, 200, { space: 'x' })
    }
    // The real home fills in the defaults of a policy when it stores one.
    if (method === 'getSpace') return json(res, 200, { policy: { ...state.created[0].policy, publishPolicy: false, publishMembers: false } })
    if (method === 'putRecord') {
      const body = await bodyOf(req)
      state.puts += 1
      if (!(dropOne && body.rkey === 'm00003')) state.records.set(`${body.collection}/${body.rkey}`, { collection: body.collection, rkey: body.rkey, value: body.record })
      return json(res, 200, {})
    }
    if (method === 'deleteRecord') { const body = await bodyOf(req); state.records.delete(`${body.collection}/${body.rkey}`); return json(res, 200, {}) }
    if (method === 'listRecords') {
      const all = [...state.records.values()]
      const start = Number(url.searchParams.get('cursor') ?? 0)
      return json(res, 200, { records: all.slice(start, start + 100), ...(start + 100 < all.length ? { cursor: String(start + 100) } : {}) })
    }
    json(res, 404, {})
  })
  return { ...home, state }
}

test('takeover restore: the chat Space comes back unchanged with a policy that names no app; extra records go; a mismatch fails', async () => {
  const dir = tmp()
  const copyDir = path.join(dir, 'snapshot')
  const records = chatRecords(230)
  writeCopy(copyDir, { records: [], blobs: new Map(), repoCar: null, manifest: { rev: '1', blobs: [] } })
  writeChats(copyDir, { records, spaceStar: null, manifest: { rev: 'r', digest: contentDigest(records) } })
  const home = await fakeNewHome()
  home.state.records.set('com.opendatingprotocol.chatMessage/extra', { collection: 'com.opendatingprotocol.chatMessage', rkey: 'extra', value: { text: 'left over' } })
  const ctx = { config: { pds: home.origin } }
  const lines = []
  try {
    const result = await restoreChats(ctx, { did, auth: { authorization: 'Bearer t' }, dir: copyDir, log: line => lines.push(line) })
    assert.deepEqual([result.restored, result.records, result.removed], [true, 231, 1])
    assert.equal(home.state.created.length, 1)
    assert.deepEqual(home.state.created[0], { spaceType: 'com.opendatingprotocol.chatSpace', skey: 'chats', policy: { $type: 'com.atproto.memberspace.policy', publicRead: false, publicWrite: false, allowedApps: [] } })
    assert.deepEqual([...home.state.records.values()].sort((a, b) => a.rkey.localeCompare(b.rkey)), [...records].sort((a, b) => a.rkey.localeCompare(b.rkey)))
    assert(!lines.join('\n').includes(SECRET))
    // run again (a resumed takeover): nothing is written twice
    const puts = home.state.puts
    assert.equal((await restoreChats(ctx, { did, auth: {}, dir: copyDir, log() {} })).written, 0)
    assert.equal(home.state.puts, puts)
  } finally { await close(home.server) }
  const broken = await fakeNewHome({ dropOne: true })
  try {
    await assert.rejects(() => restoreChats({ config: { pds: broken.origin } }, { did, auth: {}, dir: copyDir, log() {} }), error => /does not match the copy/.test(error.message) && !error.message.includes(SECRET))
  } finally { await close(broken.server) }
  // no chat copy: nothing is made, not even an empty Space
  const empty = await fakeNewHome()
  try {
    writeCopy(path.join(dir, 'plain'), { records: [], blobs: new Map(), repoCar: null, manifest: { rev: '1', blobs: [] } })
    assert.deepEqual(await restoreChats({ config: { pds: empty.origin } }, { did, auth: {}, dir: path.join(dir, 'plain'), log() {} }), { restored: false, records: 0 })
    assert.equal(empty.state.created.length, 0)
  } finally { await close(empty.server); fs.rmSync(dir, { recursive: true, force: true }) }
})
