// Drives the real server.mjs against fake upstreams (PDS, PLC directory, a writer's PDS). The @atproto packages
// are small stand-ins: a delegation token here is "h.<base64url payload>.s" and always verifies.
//   - the authority signs in once and keeps its session (the PDS limits sign-ins)
//   - a writer's server that drips bytes or cuts off cannot hold a withdrawal open
//   - a failed admission or withdrawal does not leave the PDS and the database disagreeing
//   - odd request targets, multi-byte bodies, CORS, old rows, token hashes
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { once } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const here = path.dirname(fileURLToPath(import.meta.url))
const sha = (text) => createHash('sha256').update(text).digest('hex')
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
const jwt = (expInSeconds) => `h.${b64({ exp: Math.floor(Date.now() / 1000) + expInSeconds })}.s`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const SPACE = 'at:space/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/x/main'
const AUTHORITY = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const DID1 = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'
const DID2 = 'did:plc:cccccccccccccccccccccccc'
const delegation = (iss, jti, exp = 60) => `h.${b64({ iss, sub: SPACE, jti, exp: Math.floor(Date.now() / 1000) + exp })}.s`
const newKey = (iss, jti) => sha(JSON.stringify([iss, jti]))
const running = []

async function cleanup() {
  for (const stop of running.splice(0).reverse()) await stop()
}

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-robust-'))
  t.after(async () => { await cleanup(); fs.rmSync(dir, { recursive: true, force: true }) })
  const svc = path.join(dir, 'svc')
  fs.cpSync(here, svc, { recursive: true, filter: (name) => !name.endsWith('.test.mjs') && !name.split(path.sep).includes('node_modules') })
  const stub = (pkg, source) => { const d = path.join(svc, 'node_modules', '@atproto', pkg); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'package.json'), '{"name":"x","type":"module","main":"index.js"}'); fs.writeFileSync(path.join(d, 'index.js'), source) }
  stub('crypto', 'export class P256Keypair { static async create() { return new P256Keypair() } did() { return "did:key:zfake" } }\nexport const verifySignature = () => false')
  stub('space', `const payload = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString())
export const createSpaceSigHeaders = async () => ({ headers: {} }), isP256DidKey = () => true
export const parseSpaceToken = (_t, token) => ({ payload: payload(token) })
export const verifySpaceToken = async (_t, token) => ({ payload: payload(token) })
export const spaceHostAud = (did) => did + '#atproto_pds'`)
  // The dating client's sign-in check is answered here (the service insists on https): the bearer token is the account.
  fs.writeFileSync(path.join(dir, 'preload.mjs'), `const real = globalThis.fetch
globalThis.fetch = (url, options) => {
  const target = new URL(url)
  if (!target.hostname.endsWith('.example.test')) return real(url, options)
  const subject = String(options.headers.authorization).slice(7)
  return Promise.resolve(Response.json({ subject, age: 30, emailConfirmed: true, adultConfirmed: true, consent: true }))
}
`)
  const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' })
  fs.writeFileSync(path.join(dir, 'partners.json'), JSON.stringify({ alpha: {
    type: 'http-adult', name: 'alpha', origin: 'https://alpha.example.test', verifyUrl: 'https://alpha.example.test/verify', secret: 's', profilePublicJwk: { ...jwk, kid: 'alpha' },
  } }))
  return { dir, svc, db: path.join(dir, 'admission.sqlite') }
}

// A fake PDS. `on[nsid]` replaces the default answer; every call is recorded.
async function fakePds() {
  const calls = []
  const on = {}
  const defaults = {
    'com.atproto.server.createSession': (c, res) => json(res, { accessJwt: jwt(3600), refreshJwt: jwt(86400), did: AUTHORITY }),
    'com.atproto.server.refreshSession': (c, res) => json(res, { accessJwt: jwt(3600), refreshJwt: jwt(86400), did: AUTHORITY }),
    'com.atproto.space.getDelegationToken': (c, res) => json(res, { token: 't' }),
    'com.atproto.space.authorizeSpaceSync': (c, res) => json(res, { credential: 'c' }),
    'com.atproto.memberspace.putMembers': (c, res) => json(res, {}),
    'com.atproto.memberspace.removeMembers': (c, res) => json(res, {}),
    'com.atproto.server.createInviteCode': (c, res) => json(res, { code: 'code-1' }),
  }
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const nsid = req.url.split('?')[0].replace('/xrpc/', '')
    let body
    try { body = JSON.parse(Buffer.concat(chunks).toString() || 'null') } catch { body = null }
    const call = { nsid, body, authorization: req.headers.authorization }
    calls.push(call)
    const handler = on[nsid] ?? defaults[nsid]
    if (!handler) { res.writeHead(404); res.end('{}'); return }
    await handler(call, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  running.push(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve) }))
  return { calls, on, url: `http://127.0.0.1:${server.address().port}`, count: (nsid) => calls.filter((c) => c.nsid === nsid).length }
}
function json(res, body, status = 200) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }

async function freePort() {
  return new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
}

async function start(ws, pds, extra = {}) {
  const port = await freePort()
  const child = spawn(process.execPath, ['--import', pathToFileURL(path.join(ws.dir, 'preload.mjs')).href, path.join(ws.svc, 'server.mjs')], {
    cwd: ws.svc, stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      PATH: process.env.PATH, ODP_ADMISSION_PORT: String(port), ODP_PDS_URL: pds, ODP_SPACE_URI: SPACE, ODP_SPACE_AUTHORITY_DID: AUTHORITY,
      ODP_SPACE_AUTHORITY_PASSWORD: 'p', PDS_ADMIN_PASSWORD: 'p', ODP_ADMISSION_DB: ws.db, ODP_HOME_APP_ID: 'alpha', ODP_PARTNERS_FILE: path.join(ws.dir, 'partners.json'), ...extra,
    },
  })
  const out = { port, stderr: '', child }
  child.stderr.on('data', (chunk) => { out.stderr += chunk })
  running.push(async () => { if (child.exitCode === null && child.signalCode === null) { const closed = once(child, 'close'); child.kill(); await closed } })
  for (let i = 0; i < 100; i += 1) {
    if (child.exitCode !== null) throw Error(`service stopped: ${out.stderr}`)
    try { if ((await fetch(`http://127.0.0.1:${port}/v1/apps`)).ok) return out } catch {}
    await sleep(100)
  }
  throw Error('service did not start')
}
async function stop(service) {
  if (service.child.exitCode !== null) return
  const closed = once(service.child, 'close')
  service.child.kill()
  await closed
}
const open = (ws) => { const db = new DatabaseSync(ws.db); db.exec('PRAGMA busy_timeout=5000'); return db }
function registerFeed(ws) {
  const db = open(ws)
  db.prepare('INSERT OR REPLACE INTO feed_clients VALUES (?,?)').run('alpha', sha('feed-token'))
  db.close()
}
const post = (service, route, body, headers = {}) => fetch(`http://127.0.0.1:${service.port}${route}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body),
})
const feedPost = (service, route, body) => post(service, route, body, { authorization: 'Bearer feed-token' })
const credential = (service) => feedPost(service, '/v1/space/credential', { credentialKey: 'did:key:zfake' })
const admitAs = (service, account, did, jti, exp) => post(service, '/v1/admit', { delegationToken: delegation(did, jti, exp) }, { authorization: `Bearer ${account}`, 'x-odp-client': 'alpha' })
const seedMember = (ws, did, status = 'active') => {
  const db = open(ws)
  db.prepare('INSERT OR REPLACE INTO memberships (did,admitted_at,status) VALUES (?,?,?)').run(did, 1, status)
  db.close()
}
const memberStatus = (ws, did) => { const db = open(ws); const row = db.prepare('SELECT status FROM memberships WHERE did=?').get(did); db.close(); return row?.status }
const checks = (ws) => { const db = open(ws); const rows = db.prepare('SELECT did FROM membership_checks').all(); db.close(); return rows.map((row) => row.did) }
const pendingRows = (ws) => { const db = open(ws); const n = db.prepare('SELECT COUNT(*) AS n FROM pending_admissions').get().n; db.close(); return n }

test('the authority signs in once, however many operations and parallel requests follow', async (t) => {
  const ws = workspace(t)
  const pds = await fakePds()
  pds.on['com.atproto.server.createSession'] = async (c, res) => { await sleep(100); json(res, { accessJwt: jwt(3600), refreshJwt: jwt(86400) }) }
  const service = await start(ws, pds.url)
  registerFeed(ws)
  const first = await Promise.all(Array.from({ length: 8 }, () => credential(service)))
  assert.deepEqual(first.map((r) => r.status), Array(8).fill(200))
  for (let i = 0; i < 5; i += 1) assert.equal((await credential(service)).status, 200)
  assert.equal(pds.count('com.atproto.server.createSession'), 1)
  assert.equal(pds.count('com.atproto.server.refreshSession'), 0)
  assert.ok(!service.stderr.includes('h.'), 'no token in the log')
})

test('an access token that is about to end is renewed with the refresh token, and the password is the last resort', async (t) => {
  const ws = workspace(t)
  const pds = await fakePds()
  pds.on['com.atproto.server.createSession'] = (c, res) => json(res, { accessJwt: jwt(30), refreshJwt: jwt(86400) })
  pds.on['com.atproto.server.refreshSession'] = (c, res) => json(res, { accessJwt: jwt(30), refreshJwt: jwt(86400) })
  const service = await start(ws, pds.url)
  registerFeed(ws)
  assert.equal((await credential(service)).status, 200)
  assert.equal((await credential(service)).status, 200)
  assert.equal(pds.count('com.atproto.server.createSession'), 1)
  assert.equal(pds.count('com.atproto.server.refreshSession'), 1)
  assert.ok(pds.calls.find((c) => c.nsid === 'com.atproto.server.refreshSession').authorization.startsWith('Bearer h.'))
  // the PDS refuses the refresh token: only now is the password used again
  pds.on['com.atproto.server.refreshSession'] = (c, res) => json(res, { error: 'ExpiredToken' }, 400)
  assert.equal((await credential(service)).status, 200)
  assert.equal(pds.count('com.atproto.server.createSession'), 2)
})

test('a token the PDS refuses is renewed and the call made once more, no more than once', async (t) => {
  const ws = workspace(t)
  const pds = await fakePds()
  const service = await start(ws, pds.url)
  registerFeed(ws)
  let refuse = 1
  pds.on['com.atproto.space.getDelegationToken'] = (c, res) => refuse-- > 0 ? json(res, { error: 'ExpiredToken' }, 400) : json(res, { token: 't' })
  assert.equal((await credential(service)).status, 200)
  assert.equal(pds.count('com.atproto.space.getDelegationToken'), 2)
  assert.equal(pds.count('com.atproto.server.refreshSession'), 1)
  assert.equal(pds.count('com.atproto.server.createSession'), 1)
  // always refused: two tries, then an error that is not a 401 for the member
  refuse = 1000
  const before = pds.count('com.atproto.space.getDelegationToken')
  const answer = await credential(service)
  assert.equal(answer.status, 502)
  assert.equal(pds.count('com.atproto.space.getDelegationToken') - before, 2)
})

test('a failed sign-in is not kept: the next request signs in again', async (t) => {
  const ws = workspace(t)
  const pds = await fakePds()
  let fail = true
  pds.on['com.atproto.server.createSession'] = (c, res) => fail ? json(res, { error: 'AuthenticationRequired' }, 401) : json(res, { accessJwt: jwt(3600), refreshJwt: jwt(86400) })
  const service = await start(ws, pds.url)
  registerFeed(ws)
  assert.equal((await credential(service)).status, 502)
  fail = false
  assert.equal((await credential(service)).status, 200)
  assert.equal(pds.count('com.atproto.server.createSession'), 2)
})

test('a writer server that sends a byte now and then cannot keep a withdrawal open, and nothing is removed', async (t) => {
  const ws = workspace(t)
  const pds = await fakePds()
  const plc = await fakePlc()
  const writer = await fakeWriter((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); const timer = setInterval(() => res.write(' '), 80); res.on('close', () => clearInterval(timer)) })
  const service = await start(ws, pds.url, labEnv(plc, writer, 800))
  seedMember(ws, DID1)
  const started = Date.now()
  const answer = await post(service, '/v1/withdraw', { delegationToken: delegation(DID1, 'j1') })
  assert.equal(answer.status, 502)
  assert.ok(Date.now() - started < 4000, `took ${Date.now() - started} ms`)
  assert.equal(pds.count('com.atproto.memberspace.removeMembers'), 0)
  assert.equal(memberStatus(ws, DID1), 'active')
  assert.equal(pendingRows(ws), 0)
})

test('a writer answer that is cut off, or too big in bytes, ends the withdrawal at once', async (t) => {
  const ws = workspace(t)
  const pds = await fakePds()
  const plc = await fakePlc()
  let mode = 'cut'
  const writer = await fakeWriter((req, res) => {
    if (mode === 'cut') { res.writeHead(200, { 'content-length': '1000' }); res.write('{"records":'); setTimeout(() => res.socket.destroy(), 50); return }
    res.writeHead(200); res.end('é'.repeat(1_100_000)) // 2.2 MB in bytes, 1.1 M characters
  })
  const service = await start(ws, pds.url, labEnv(plc, writer, 8000))
  seedMember(ws, DID1)
  for (const m of ['cut', 'big']) {
    mode = m
    const started = Date.now()
    assert.equal((await post(service, '/v1/withdraw', { delegationToken: delegation(DID1, `j-${m}`) })).status, 502, m)
    assert.ok(Date.now() - started < 3000, `${m} took ${Date.now() - started} ms`)
  }
  assert.equal(pds.count('com.atproto.memberspace.removeMembers'), 0)
})

test('an admission that fails after the PDS added the member takes the member out again', async (t) => {
  const ws = workspace(t)
  const pds = await fakePds()
  const service = await start(ws, pds.url)
  // the database write fails: the token is found to be used while the PDS call is in flight
  pds.on['com.atproto.memberspace.putMembers'] = (c, res) => {
    const db = open(ws); db.prepare('INSERT INTO used_tokens (jti_hash,used_at) VALUES (?,?)').run(newKey(DID1, 'j1'), Date.now()); db.close()
    json(res, {})
  }
  const answer = await admitAs(service, 'u1', DID1, 'j1')
  assert.equal(answer.status, 500)
  assert.equal((await answer.json()).error, 'Internal error')
  const removals = pds.calls.filter((c) => c.nsid === 'com.atproto.memberspace.removeMembers')
  assert.equal(removals.length, 1)
  assert.deepEqual(removals[0].body.dids, [DID1])
  assert.equal(pendingRows(ws), 0)
})

test('a DID suspended while its admission was under way is taken out again and stays suspended', async (t) => {
  const ws = workspace(t)
  const pds = await fakePds()
  const service = await start(ws, pds.url)
  pds.on['com.atproto.memberspace.putMembers'] = (c, res) => { seedMember(ws, DID1, 'suspended'); json(res, {}) }
  assert.equal((await admitAs(service, 'u1', DID1, 'j1')).status, 500)
  assert.equal(pds.count('com.atproto.memberspace.removeMembers'), 1)
  assert.equal(memberStatus(ws, DID1), 'suspended')
})

test('a failed admission of a DID that is an active member here leaves that member in the Space, and the caller sees the original error', async (t) => {
  const ws = workspace(t)
  const pds = await fakePds()
  const service = await start(ws, pds.url)
  seedMember(ws, DID1)
  pds.on['com.atproto.memberspace.putMembers'] = (c, res) => {
    const db = open(ws); db.prepare('INSERT OR IGNORE INTO used_tokens (jti_hash,used_at) VALUES (?,?)').run(newKey(DID1, 'j1'), Date.now()); db.close()
    json(res, {})
  }
  assert.equal((await admitAs(service, 'u2', DID1, 'j1')).status, 500)
  assert.equal(pds.count('com.atproto.memberspace.removeMembers'), 0)
  assert.equal(memberStatus(ws, DID1), 'active')
  // a clean-up that fails is logged and does not change what the caller gets
  seedMember(ws, DID2, 'withdrawn')
  pds.on['com.atproto.memberspace.putMembers'] = (c, res) => {
    const db = open(ws); db.prepare('INSERT OR IGNORE INTO used_tokens (jti_hash,used_at) VALUES (?,?)').run(newKey(DID2, 'j2'), Date.now()); db.close()
    json(res, {})
  }
  pds.on['com.atproto.memberspace.removeMembers'] = (c, res) => json(res, { error: 'Boom' }, 500)
  assert.equal((await admitAs(service, 'u3', DID2, 'j2')).status, 500)
  assert.match(service.stderr, /Could not settle a Space membership yet/)
})

test('a membership the PDS and the database disagree on is settled later, also after a restart', async (t) => {
  const ws = workspace(t)
  const pds = await fakePds()
  const inSpace = new Set()
  let down = false
  const change = (apply) => (c, res) => { if (!down) apply(c.body); json(res, down ? { error: 'Boom' } : {}, down ? 500 : 200) }
  // The first admission is carried out, but its answer is lost, and from then on the PDS is down.
  pds.on['com.atproto.memberspace.putMembers'] = (c, res) => { change((body) => inSpace.add(body.members[0].did))({ ...c }, { writeHead() {}, end() {} }); down = true; res.socket.destroy() }
  pds.on['com.atproto.memberspace.removeMembers'] = change((body) => body.dids.forEach((did) => inSpace.delete(did)))
  let service = await start(ws, pds.url)
  assert.equal((await admitAs(service, 'u1', DID1, 'j1')).status, 502)
  assert.deepEqual([[...inSpace], memberStatus(ws, DID1), checks(ws), pendingRows(ws)], [[DID1], undefined, [DID1], 0])
  await stop(service)

  // A machine that stopped in the middle of a withdrawal: the PDS has let the member go, the database has not.
  seedMember(ws, DID2)
  const db = open(ws)
  db.prepare('INSERT INTO membership_checks (did,since) VALUES (?,?)').run(DID2, 1)
  db.prepare('INSERT INTO pending_admissions (sub,did,jti_hash,started_at) VALUES (?,?,?,?)').run(`@withdraw:${DID2}`, DID2, 'old', Date.now() - 600000)
  db.close()
  down = false
  pds.on['com.atproto.memberspace.putMembers'] = change((body) => inSpace.add(body.members[0].did))
  service = await start(ws, pds.url)
  for (let i = 0; i < 50 && checks(ws).length; i += 1) await sleep(100)
  assert.deepEqual([[...inSpace], checks(ws), pendingRows(ws)], [[DID2], [], 0])
  // Nothing stands in the way of the person who was turned away: a new try is admitted.
  assert.equal((await admitAs(service, 'u1', DID1, 'j2')).status, 200)
  assert.deepEqual([[...inSpace].sort(), memberStatus(ws, DID1), checks(ws)], [[DID1, DID2], 'active', []])
})

test('a failed withdrawal puts back only a member who is still active', async (t) => {
  const ws = workspace(t)
  const pds = await fakePds()
  const plc = await fakePlc()
  let reads = 0
  let suspendMeanwhile = true
  const writer = await fakeWriter((req, res) => {
    reads += 1
    if (reads % 2 === 0) { // the second look, after the removal: records are found, and someone was suspended meanwhile
      if (suspendMeanwhile) seedMember(ws, DID1, 'suspended')
      return json(res, { records: [{}] })
    }
    json(res, { records: [] })
  })
  const service = await start(ws, pds.url, labEnv(plc, writer, 8000))
  seedMember(ws, DID1)
  assert.equal((await post(service, '/v1/withdraw', { delegationToken: delegation(DID1, 'j1') })).status, 409)
  assert.ok(pds.count('com.atproto.memberspace.removeMembers') >= 1)
  assert.equal(pds.count('com.atproto.memberspace.putMembers'), 0)
  assert.equal(memberStatus(ws, DID1), 'suspended')
  // control: the member stays active, so the removal is undone
  seedMember(ws, DID2)
  suspendMeanwhile = false
  assert.equal((await post(service, '/v1/withdraw', { delegationToken: delegation(DID2, 'j2') })).status, 409)
  assert.deepEqual(pds.calls.filter((c) => c.nsid === 'com.atproto.memberspace.putMembers').map((c) => c.body.members[0].did), [DID2])
})

test('a request target that is not a path gets 400 and no log entry', async (t) => {
  const ws = workspace(t)
  const service = await start(ws, 'http://127.0.0.1:9')
  for (const target of ['//', '/\\', '//evil.example/v1/apps', '/\\evil.example']) {
    const socket = net.connect(service.port, '127.0.0.1')
    socket.write(`GET ${target} HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n`)
    let text = ''
    for await (const chunk of socket) text += chunk
    assert.match(text, /^HTTP\/1\.1 400 /, target)
  }
  assert.equal((await fetch(`http://127.0.0.1:${service.port}/v1/apps?x=1`)).status, 200)
  assert.ok(!service.stderr.includes('admission request failed'), service.stderr)
})

test('the size limit counts bytes, and a character split between two chunks stays whole', async (t) => {
  const ws = workspace(t)
  const pds = await fakePds()
  const service = await start(ws, pds.url)
  registerFeed(ws)
  // 9000 characters but 18000 bytes
  assert.equal((await feedPost(service, '/v1/space/credential', { credentialKey: 'é'.repeat(9000) })).status, 413)
  // memberKey of 40 characters is exactly 80 bytes; a split character must not turn into two replacement characters
  const text = JSON.stringify({ ownerDid: DID1, memberKey: 'é'.repeat(40), delegationToken: delegation(DID2, 'j1') })
  const bytes = Buffer.from(text)
  const cut = bytes.indexOf('é') + 39 // inside the 20th é
  const socket = net.connect(service.port, '127.0.0.1')
  socket.setNoDelay(true)
  socket.write(Buffer.concat([Buffer.from(`POST /v1/intimate-space HTTP/1.1\r\nhost: x\r\nconnection: close\r\nauthorization: Bearer feed-token\r\ncontent-type: application/json\r\ncontent-length: ${bytes.length}\r\n\r\n`), bytes.subarray(0, cut)]))
  await sleep(150)
  socket.write(bytes.subarray(cut))
  let answer = ''
  for await (const chunk of socket) answer += chunk
  // past the key check the home reaches "private profile sharing is unavailable" (no adapter in this setup)
  assert.match(answer, /^HTTP\/1\.1 503 /, answer.slice(0, 200))
})

test('a refused origin gets no allow-origin header, an allowed one does', async (t) => {
  const ws = workspace(t)
  const service = await start(ws, 'http://127.0.0.1:9')
  const options = (origin) => fetch(`http://127.0.0.1:${service.port}/v1/invites`, { method: 'OPTIONS', headers: { origin, 'x-odp-client': 'alpha' } })
  const refused = await options('https://evil.example.test')
  assert.equal(refused.status, 403)
  assert.equal(refused.headers.get('access-control-allow-origin'), null)
  const allowed = await options('https://alpha.example.test')
  assert.equal(allowed.status, 204)
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://alpha.example.test')
})

test('rows that can no longer matter are deleted at start, the others stay', async (t) => {
  const ws = workspace(t)
  const first = await start(ws, 'http://127.0.0.1:9')
  await stop(first)
  const db = open(ws)
  const now = Date.now()
  const hour = 3600000
  for (const [h, age] of [['old', 48 * hour], ['recent', hour]]) db.prepare('INSERT INTO used_tokens VALUES (?,?)').run(h, now - age)
  for (const [age] of [[48 * hour], [26 * hour], [23 * hour], [hour]]) db.prepare('INSERT INTO issuances VALUES (?,?)').run('s', now - age)
  db.close()
  await start(ws, 'http://127.0.0.1:9')
  const after = open(ws)
  assert.deepEqual(after.prepare('SELECT jti_hash FROM used_tokens').all().map((r) => r.jti_hash), ['recent'])
  assert.equal(after.prepare('SELECT COUNT(*) AS n FROM issuances').get().n, 2)
  after.close()
})

test('both feeds go on above every number given out before, so a restored home is not silent', async (t) => {
  const ws = workspace(t)
  const pds = await fakePds()
  const before = Date.now()
  await start(ws, pds.url)
  const db = open(ws)
  const rows = db.prepare("SELECT name, seq FROM sqlite_sequence WHERE name IN ('writer_events','owner_profile_events') ORDER BY name").all()
  db.close()
  assert.deepEqual(rows.map((row) => row.name), ['owner_profile_events', 'writer_events'])
  for (const row of rows) assert.ok(row.seq >= before && row.seq <= Date.now(), `${row.name} starts at ${row.seq}`)
})

test("private tags work on a home without Cherishly: the home's own app decides who may read them", async (t) => {
  const ws = workspace(t)
  const pds = await fakePds()
  const found = `at:space/${DID2}/com.opendatingprotocol.intimateSpace/intimate-${'a'.repeat(32)}`
  // Two apps on this home. "seed" is its own app and holds the matches; "alpha" asks on behalf of a member.
  const partners = JSON.parse(fs.readFileSync(path.join(ws.dir, 'partners.json'), 'utf8'))
  partners.seed = { type: 'supabase-adult', name: 'Seed', origin: 'https://seed.example.test', url: 'https://api.seed.example.test', publicKey: 'p', serviceKey: 'k' }
  fs.writeFileSync(path.join(ws.dir, 'partners.json'), JSON.stringify(partners))
  fs.writeFileSync(path.join(ws.dir, 'preload.mjs'), `const real = globalThis.fetch
globalThis.fetch = (url, options) => {
  const target = new URL(url)
  if (!target.hostname.endsWith('.example.test')) return real(url, options)
  if (target.href !== 'https://api.seed.example.test/rest/v1/rpc/find_intimate_space_for_reader') return Promise.resolve(new Response('{}', { status: 404 }))
  const asked = JSON.parse(options.body)
  return Promise.resolve(Response.json(asked.p_owner_did === '${DID2}' && asked.p_reader_did === '${DID1}' && asked.p_app_id === 'alpha' ? '${found}' : null))
}
`)
  const service = await start(ws, pds.url, { ODP_HOME_APP_ID: 'seed' })
  registerFeed(ws)
  const answer = await feedPost(service, '/v1/intimate-space', { ownerDid: DID2, delegationToken: delegation(DID1, 'tags-1') })
  assert.equal(answer.status, 200)
  assert.deepEqual(await answer.json(), { spaceUri: found })
})

test('two issuers with the same jti do not block each other, and a token used before the update is still refused', async (t) => {
  const ws = workspace(t)
  const pds = await fakePds()
  const service = await start(ws, pds.url)
  assert.equal((await admitAs(service, 'u1', DID1, 'same-jti')).status, 200)
  assert.equal((await admitAs(service, 'u2', DID2, 'same-jti')).status, 200)
  assert.equal((await admitAs(service, 'u3', DID1, 'same-jti')).status, 409)
  // a row in the old form: the hash of the jti alone
  const db = open(ws)
  db.prepare('INSERT INTO used_tokens VALUES (?,?)').run(sha('legacy-jti'), Date.now())
  db.close()
  assert.equal((await admitAs(service, 'u4', 'did:plc:dddddddddddddddddddddddd', 'legacy-jti')).status, 409)
  // a delegation token that would live for a day is not accepted
  assert.equal((await admitAs(service, 'u5', 'did:plc:dddddddddddddddddddddddd', 'long', 86400)).status, 403)
})

// fakes for the writer's side
async function fakePlc() {
  const server = http.createServer((req, res) => {
    const did = decodeURIComponent(req.url.slice(1))
    json(res, { id: did, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://writer.example.test' }] })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  running.push(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve) }))
  return `http://127.0.0.1:${server.address().port}`
}
async function fakeWriter(handler) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  running.push(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve) }))
  return `http://127.0.0.1:${server.address().port}`
}
const labEnv = (plc, writer, deadline) => ({ ODP_ALLOW_LOCAL_PLC: 'true', ODP_PLC_URL: plc, ODP_LAB_WRITER_PDS_URL: writer, ODP_LAB_WRITER_DEADLINE_MS: String(deadline) })
