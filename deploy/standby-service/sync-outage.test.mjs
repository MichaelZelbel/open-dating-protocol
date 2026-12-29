import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { mock, test } from 'node:test'
import { P256Keypair } from '@atproto/crypto'
import { COMMIT_MAC_PROFILE, createCommitMacHeaders, decapsulate, parseMacRequest } from '@atproto/space'
import { recordedDownSince, retryAfterMs } from './common.mjs'
import { APP_CLIENT, OLD_PDS, PUBLIC_PDS, pictureCid, profileRecords } from './fake-homes.mjs'
import { createService } from './server.mjs'
import { newAttestationKey, ownerSpace } from './space-read.mjs'
import { homePause, startPolling, syncEnrollment } from './sync.mjs'
import { takeoverPlan } from './takeover.mjs'

// When does this standby believe that the member's home is down, and for how long? The home is a stand-in on loopback
// that the poller reaches under a made-up HTTPS name, and the clock is moved by hand.

const MIN = 60_000
const DAY = 24 * 60 * MIN
const THIRD_PDS = 'https://third.example'
const START = Date.UTC(2026, 11, 1, 12, 0, 0)
const code = promise => promise.then(() => 'allowed', error => error.code ?? error.message)
async function until(what, condition) {
  for (let tries = 0; !condition(); tries += 1) {
    assert(tries < 1000, `${what} did not happen`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}
const refused = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
const timedOut = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })

// `home` says how the member's home behaves: `down`, `medium` (how many it lists), `fail` (method -> error or answer),
// `silent` (every request runs into its timeout, and the clock with it), `takes` (milliseconds each answer needs), and
// `moved` (member -> another home, which is up unless `thirdDown` says otherwise). `asked` holds every request to it,
// also those without an answer.
async function setup(names = ['a']) {
  mock.timers.enable({ apis: ['Date'], now: START })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-outage-'))
  const kem = await P256Keypair.create()
  const dids = names.map(name => (name.length > 1 ? name : `did:plc:${name.repeat(24)}`))
  const home = { down: false, cids: [], fail: {}, rev: 1, calls: [], asked: [], moved: {} }
  const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)) }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const did = dids.find(item => decodeURIComponent(url.href).includes(item) || Buffer.concat(chunks).includes(item))
    if (url.pathname === '/v1/apps') return json(res, 200, { apps: [{ id: 'cherishly', clientId: APP_CLIENT }] })
    if (url.pathname.startsWith('/plc/')) {
      if (url.pathname.endsWith('/data')) return json(res, 200, { rotationKeys: ['did:key:zMember', 'did:key:zStandby'], verificationMethods: { atproto: 'did:key:zS' } })
      return json(res, 200, { service: [{ id: '#atproto_pds', serviceEndpoint: home.moved[did] ?? OLD_PDS }], alsoKnownAs: [], verificationMethod: [{ id: `${did}#atproto_kem`, publicKeyMultibase: kem.did().slice('did:key:'.length) }] })
    }
    if (url.pathname.endsWith('com.atproto.admin.getAccountInfo')) return json(res, 400, { error: 'NotFound', message: 'Account not found' })
    const method = url.pathname.replace('/xrpc/com.atproto.', '')
    home.calls.push(method)
    const answer = home.fail[method]
    if (answer) return json(res, answer.status, { error: answer.error ?? 'Error', message: answer.message }, answer.headers)
    if (method === 'space.authorizeSpaceSync') return Buffer.concat(chunks).includes('chatSpace') ? json(res, 400, { error: 'NotAllowed' }) : json(res, 200, { credential: 'credential' })
    if (method === 'space.getLatestCommit') {
      const request = parseMacRequest(req.headers['accept-signature'], COMMIT_MAC_PROFILE)
      const data = Buffer.from('fictional Space state')
      const commit = { space: ownerSpace(did), repo: did, ver: 1, rev: `rev-${home.rev}`, data }
      const { headers } = createCommitMacHeaders(commit, { ...request, sharedSecret: decapsulate(kem, request.keyShare) })
      return json(res, 200, { commit: { ...commit, data: { $bytes: data.toString('base64') } } }, headers)
    }
    if (method === 'space.listRecords') return json(res, 200, { records: profileRecords })
    if (method === 'space.listBlobs') return json(res, 200, { cids: home.cids })
    if (method === 'space.getBlob') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end('a fictional picture') }
    if (method === 'sync.getLatestCommit') return json(res, 400, { error: 'RepoNotFound' })
    json(res, 404, { error: 'NotFound' })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const { fetch } = globalThis
  globalThis.fetch = async (url, init) => {
    if (home.thirdDown && String(url).startsWith(THIRD_PDS)) throw refused()
    if (String(url).startsWith(THIRD_PDS)) return fetch(String(url).replace(THIRD_PDS, origin), init)
    if (!String(url).startsWith(OLD_PDS)) return fetch(url, init)
    home.asked.push(`${url} ${init.body ?? ''}`)
    if (home.down) throw refused()
    if (home.silent) { mock.timers.setTime(Date.now() + 15_000); throw timedOut() }
    if (home.takes) mock.timers.setTime(Date.now() + home.takes)
    if (home.hang && String(url).includes(home.hang)) throw timedOut()
    return fetch(String(url).replace(OLD_PDS, origin), init)
  }
  const config = {
    port: 0, dataDir: dir, pds: origin, publicPds: PUBLIC_PDS, pdsHostname: 'standby.example', accountsOrigin: origin, plcUrl: `${origin}/plc`, homeName: 'Test', allowLocal: true,
    keySecret: '', pollSeconds: 60, minPrimaryDownMinutes: 30, maxCopyGapMinutes: 15, attestationKey: newAttestationKey('t'),
  }
  const service = createService(config)
  const { store } = service.ctx
  for (const did of dids) {
    store.insert({ did, app_id: 'cherishly', status: 'active', rotation_key: 'x', rotation_did: 'did:key:zStandby', recovery_key: 'z', delivery_jwk: '{}', created_at: 1, primary_pds: OLD_PDS })
  }
  const ctx = { ...service.ctx, probePrimary: async () => ({ state: 'down', attempts: 3 }) }
  const [did] = dids
  return {
    dir, home, store, service, ctx, did, dids, origin,
    row: () => store.get(did),
    // One poll of this member; a failed one is part of these tests.
    poll: () => syncEnrollment(ctx, store.get(did)).catch(error => error),
    pass: ms => mock.timers.setTime(Date.now() + ms),
    close: async () => {
      globalThis.fetch = fetch
      mock.timers.reset()
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections() })
      store.db.close()
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

test('a home that answers again ends the recorded outage, also when the copy keeps failing for another reason', async () => {
  for (const trouble of ['too many pictures', 'a picture that never arrives', 'an error of the home']) {
    const { home, row, poll, pass, ctx, did, close } = await setup()
    try {
      await poll()
      assert.equal(row().fail_count, 0, row().last_error)
      const confirmed = row().last_ok_at
      // One short outage ...
      home.down = true
      pass(MIN)
      await poll()
      assert.equal(row().primary_down_since, START + MIN)
      // ... and then weeks in which the home answers and no copy works.
      home.down = false
      home.rev = 2
      if (trouble === 'too many pictures') home.cids = Array.from({ length: 101 }, (_, i) => `cid-${i}`)
      if (trouble === 'a picture that never arrives') { home.cids = [pictureCid]; home.hang = 'space.getBlob' }
      if (trouble === 'an error of the home') home.fail['space.listRecords'] = { status: 500 }
      pass(MIN)
      for (let days = 0; days < 21; days += 1) { await poll(); pass(DAY) }
      await poll()
      const down = row().primary_down_since
      // A timeout is a new outage from this moment on, never the old one.
      assert.equal(down, trouble === 'a picture that never arrives' ? Date.now() : null, trouble)
      assert.equal(row().fail_count, 23)
      assert.equal(row().last_ok_at, confirmed)
      // Now the home really goes down for good. The copy is three weeks old, and the takeover says so.
      home.down = true
      for (let minute = 0; minute < 40; minute += 1) { pass(MIN); await poll() }
      assert.equal(await code(takeoverPlan(ctx, did)), 'CopyIsOld', trouble)
      assert.equal(await code(takeoverPlan(ctx, did, { force: true })), 'CopyIsOld', trouble)
    } finally { await close() }
  }
})

test('a real outage still counts from its first failed poll, however long it lasts', async () => {
  const { home, row, poll, pass, ctx, did, close } = await setup()
  try {
    await poll()
    home.down = true
    for (let hour = 0; hour < 30; hour += 1) { pass(60 * MIN); await poll() }
    assert.equal(row().primary_down_since, START + 60 * MIN)
    const plan = await takeoverPlan({ ...ctx, config: { ...ctx.config, maxCopyGapMinutes: 60 } }, did)
    assert.equal(plan.downForMs, 29 * 60 * MIN)
    assert.equal(plan.copy.gapBeforeOutageMs, 60 * MIN)
  } finally { await close() }
})

test('an outage nobody went on watching does not count: the service was stopped, or its disk was full', async () => {
  const { home, row, poll, pass, ctx, did, store, close } = await setup()
  try {
    await poll()
    home.down = true
    pass(MIN)
    await poll()
    // The disk is full while the home answers again, so not even the end of the outage can be saved.
    home.down = false
    const full = { ...store, update() { throw new Error('database or disk is full') } }
    for (let day = 0; day < 10; day += 1) { pass(DAY); await syncEnrollment({ ...ctx, store: full }, row()).catch(() => {}) }
    assert.equal(row().primary_down_since, START + MIN, 'the old mark is still in the database')
    assert.equal(await code(takeoverPlan(ctx, did)), 'PrimaryNotRecordedDown')
    // With space again, the next failed poll starts a new outage, and the copy is as old as it is.
    home.down = true
    await poll()
    assert.equal(row().primary_down_since, Date.now())
    pass(31 * MIN)
    await poll()
    assert.equal(await code(takeoverPlan(ctx, did)), 'CopyIsOld')
  } finally { await close() }
  assert.equal(recordedDownSince({ primary_down_since: 5, primary_down_seen_at: 100 * MIN }, 200 * MIN), 5)
  assert.equal(recordedDownSince({ primary_down_since: 5, primary_down_seen_at: 100 * MIN }, 221 * MIN), null)
  assert.equal(recordedDownSince({ primary_down_since: 5, primary_down_seen_at: 100 * MIN }, 221 * MIN, 3600), 5, 'a slow poller is given three polls')
  assert.equal(recordedDownSince({ primary_down_since: null }, 1), null)
})

test('the status says how current the copy is, and that it fails although the home answers', async () => {
  const { home, poll, pass, store, service, did, close } = await setup()
  store.db.prepare('INSERT INTO apps (id, token_hash) VALUES (?, ?)').run('cherishly', createHash('sha256').update('token').digest('hex'))
  await new Promise(resolve => service.server.listen(0, '127.0.0.1', resolve))
  const status = async () => (await fetch(`http://127.0.0.1:${service.server.address().port}/v1/standby/enrollments/${did}`, { headers: { authorization: 'Bearer token' } })).json()
  try {
    assert.equal((await status()).copy.state, 'none')
    await poll()
    const good = await status()
    assert.deepEqual([good.copy.state, good.copy.confirmedAt, good.primary.reachable], ['ok', START, true])
    home.fail['space.listRecords'] = { status: 500, error: 'InternalServerError' }
    home.rev = 2
    for (let i = 0; i < 3; i += 1) { pass(MIN); await poll() }
    const bad = await status()
    assert.deepEqual([bad.copy.state, bad.copy.confirmedAt, bad.lastCheckedAt], ['failed', START, START + 3 * MIN])
    assert.deepEqual([bad.primary.reachable, bad.primary.unreachableSince, bad.primary.consecutiveFailures], [true, null, 3])
    assert.match(bad.primary.lastError, /HTTP 500/)
    // The profile is current, but the member's public repository cannot be asked for.
    home.fail = { 'sync.getLatestCommit': { status: 500 } }
    home.rev = 1
    pass(MIN)
    await poll()
    assert.equal((await status()).copy.state, 'unconfirmed')
  } finally {
    await new Promise(resolve => { service.server.close(resolve); service.server.closeAllConnections() })
    await close()
  }
})

test('the health check fails while the service cannot write, although it can read', async t => {
  const { dir, store, service, close } = await setup()
  await new Promise(resolve => service.server.listen(0, '127.0.0.1', resolve))
  const health = async () => { const answer = await fetch(`http://127.0.0.1:${service.server.address().port}/v1/standby/health`); return [answer.status, await answer.json()] }
  const log = t.mock.method(console, 'error', () => {})
  try {
    assert.deepEqual(await health(), [200, { ok: true }])
    // What SQLite does with a database file that belongs to another user: it reads and does not write.
    store.db.exec('PRAGMA query_only=ON')
    const [status, body] = await health()
    assert.deepEqual([status, body.error], [503, 'NotWritable'])
    assert.match(body.message, /user the service runs as/)
    assert(!body.message.includes(dir) && log.mock.callCount() === 1)
    store.db.exec('PRAGMA query_only=OFF')
    assert.deepEqual(await health(), [200, { ok: true }])
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM removals').get().n, 0, 'the check leaves nothing behind')
    fs.rmSync(path.join(dir, 'copies'), { recursive: true })
    assert.equal((await health())[0], 503)
  } finally {
    await new Promise(resolve => { service.server.close(resolve); service.server.closeAllConnections() })
    await close()
  }
})

test('a copy that was damaged on the disk is noticed and fetched again while the home is still there', async () => {
  const { home, row, poll, pass, store, did, close } = await setup()
  const file = (...names) => path.join(store.dir(did), ...names)
  const picture = file('blobs', pictureCid)
  const whole = () => assert.deepEqual([JSON.parse(fs.readFileSync(file('records.json'), 'utf8')), fs.readFileSync(picture, 'utf8'), row().fail_count], [profileRecords, 'a fictional picture', 0])
  try {
    home.cids = [pictureCid]
    await poll()
    // A file that is cut off or gone is seen at the next check.
    for (const damage of [() => fs.writeFileSync(picture, 'a fict'), () => fs.rmSync(picture)]) {
      damage()
      pass(MIN)
      await poll()
      whole()
    }
    // A file with its old size and other bytes, or damaged records, at the latest one day later.
    for (const damage of [() => fs.writeFileSync(picture, 'X fictional picture'), () => fs.writeFileSync(file('records.json'), '[]')]) {
      pass(MIN)
      await poll()
      damage()
      pass(DAY)
      await poll()
      whole()
    }
    // An edit of the profile does not carry a damaged file over into the new copy.
    fs.writeFileSync(picture, 'X fictional picture')
    home.rev = 2
    pass(MIN)
    await poll()
    whole()
    // While nothing is wrong and nothing changed, nothing is fetched.
    pass(MIN)
    await poll()
    home.calls.length = 0
    pass(MIN)
    await poll()
    assert(!home.calls.includes('space.getBlob') && !home.calls.includes('space.listRecords'))
  } finally { await close() }
})

test('a home that asks for fewer requests is not down, and all its members are left alone for the time it names', async () => {
  const { home, row, poll, pass, close } = await setup()
  try {
    await poll()
    home.fail['space.authorizeSpaceSync'] = { status: 429, error: 'RateLimitExceeded', headers: { 'retry-after': '120' } }
    pass(MIN)
    await poll()
    assert.deepEqual([row().primary_down_since, row().fail_count], [null, 1])
    assert.match(row().last_error, /429/)
    assert.equal(homePause(OLD_PDS), 2 * MIN)
    // Not one more request until then, and the app is told to come back.
    const calls = home.calls.length
    pass(MIN)
    assert.equal(await code(poll().then(error => { throw error })), 'SyncBusy')
    assert.deepEqual([home.calls.length, row().fail_count, row().last_checked_at], [calls, 1, START + MIN])
    home.fail = {}
    pass(MIN)
    await poll()
    assert.deepEqual([row().fail_count, row().last_ok_at], [0, Date.now()])
    // A limit met in the middle, where the copy itself still works, counts as well, and ends this round.
    home.fail['sync.getLatestCommit'] = { status: 429 }
    pass(MIN)
    home.calls.length = 0
    await poll()
    assert.equal(home.calls.at(-1), 'sync.getLatestCommit')
    assert.equal(homePause(OLD_PDS), 5 * MIN, 'a home that names no time gets five minutes')
    pass(5 * MIN)
    assert.equal(homePause(OLD_PDS), 0)
  } finally { await close() }
})

// Rounds of the poller until something is true.
async function rounds(ctx, condition, what) {
  const timer = startPolling({ ...ctx, config: { ...ctx.config, pollSeconds: 0.02 } }, { error() {} })
  try { await until(what, condition) } finally { clearInterval(timer); await new Promise(resolve => setTimeout(resolve, 100)) }
}

test('a switched-off home with many members is found down once, and no copy gets old by the checking', async () => {
  const abc = 'abcdefghijklmnopqrstuvwxyz234567'
  const { home, store, ctx, dids, pass, close } = await setup(Array.from({ length: 40 }, (_, i) => `did:plc:${'b'.repeat(22)}${abc[i >> 5]}${abc[i & 31]}`))
  const everyone = () => store.all('active')
  try {
    await rounds(ctx, () => everyone().every(e => e.last_ok_at), 'the first copies')
    home.silent = true
    home.asked.length = 0
    pass(MIN)
    const dark = Date.now()
    await rounds(ctx, () => everyone().every(e => e.primary_down_since), 'the outage')
    assert.deepEqual([...new Set(everyone().map(e => e.primary_down_since))], [dark], 'the outage of the home is the outage of each member')
    assert(everyone().every(e => e.fail_count > 0 && /timeout/.test(e.last_error)))
    // A round asks two things: for one member, and whether the home answers at all. Never for the chats of a silent home.
    const asked = home.asked.length
    assert(asked <= 2 * Math.max(...everyone().map(e => e.fail_count)), `${asked} requests`)
    assert(!home.asked.some(request => request.includes('chatSpace')))
    // The rule for a takeover stays as it is: 30 minutes seen by the poller, three failed probes, a current copy.
    const members = [dids[0], dids[39]]
    for (const did of members) assert.equal(await code(takeoverPlan(ctx, did)), 'PrimaryNotDownLongEnough')
    const target = dark + 31 * MIN
    await rounds(ctx, () => { if (Date.now() < target) pass(MIN); return Date.now() >= target }, 'half an hour')
    for (const did of members) assert.equal((await takeoverPlan(ctx, did)).copy.old, false)
    // It answers again: every mark goes in the next round.
    home.silent = false
    await rounds(ctx, () => everyone().every(e => e.primary_down_since == null && e.fail_count === 0), 'the end of the outage')
    assert.equal(await code(takeoverPlan(ctx, dids[39])), 'PrimaryNotRecordedDown')
  } finally { await close() }
})

test('trouble with one member is not an outage of the home, and a member who moved away is checked where they live', async () => {
  const { home, store, ctx, dids, pass, close } = await setup(['a', 'b', 'c'])
  const [stuck, other, gone] = dids
  const down = () => dids.map(did => store.get(did).primary_down_since != null)
  try {
    await rounds(ctx, () => dids.every(did => store.get(did).last_ok_at), 'the first copies')
    // Requests for one member run into a timeout; the home answers everybody else and its health check.
    home.hang = encodeURIComponent(stuck)
    pass(MIN)
    await rounds(ctx, () => store.get(stuck).fail_count > 1 && store.get(other).last_ok_at === Date.now(), 'checks after the trouble began')
    assert.deepEqual(down(), [true, false, false])
    // The home goes down, but one member lives elsewhere by now.
    home.hang = null
    home.down = true
    home.moved[gone] = THIRD_PDS
    pass(MIN)
    await rounds(ctx, () => store.get(other).primary_down_since != null && store.get(gone).last_ok_at === Date.now(), 'the outage')
    assert.deepEqual(down(), [true, true, false])
    assert.equal(store.get(gone).primary_pds, THIRD_PDS)
  } finally { await close() }
})

test('an outage stays with the home it was seen at when the member moves to another one', async () => {
  const { home, row, poll, pass, ctx, did, close } = await setup()
  try {
    await poll()
    home.down = true
    for (let minute = 0; minute < 40; minute += 1) { pass(MIN); await poll() }
    assert.equal(row().primary_down_since, START + MIN)
    // The member moves with the recovery key, and the new home is down at the first look.
    home.moved[did] = THIRD_PDS
    home.thirdDown = true
    pass(MIN)
    await poll()
    assert.deepEqual([row().primary_pds, row().primary_down_since], [THIRD_PDS, Date.now()])
    assert.equal(await code(takeoverPlan(ctx, did, { acceptOldCopy: true })), 'PrimaryNotDownLongEnough')
    // From here on it counts for the new home as for any other.
    for (let minute = 0; minute < 31; minute += 1) { pass(MIN); await poll() }
    assert.equal(await code(takeoverPlan(ctx, did, { acceptOldCopy: true })), 'allowed')
  } finally { await close() }
})

test('a home that keeps a check waiting holds up nobody at another home', async () => {
  const { home, store, ctx, dids, pass, close } = await setup(['a', 'b', 'c'])
  const [first, second, elsewhere] = dids
  let release
  const held = new Promise(resolve => { release = resolve })
  try {
    await rounds(ctx, () => dids.every(did => store.get(did).last_ok_at), 'the first copies')
    store.update(elsewhere, { primary_pds: THIRD_PDS })
    home.moved[elsewhere] = THIRD_PDS
    const { fetch } = globalThis
    globalThis.fetch = async (url, init) => { if (String(url).startsWith(OLD_PDS)) await held; return fetch(url, init) }
    let checks = 0
    const { get } = store
    const seen = new Set()
    const watched = { ...store, get: did => { seen.add(did); if (did === elsewhere) checks += 1; return get(did) } }
    pass(MIN)
    const timer = startPolling({ ...ctx, store: watched, config: { ...ctx.config, pollSeconds: 0.02 } }, { error() {} })
    try {
      await until('three rounds at the other home', () => { pass(1); return checks >= 12 })
      assert(seen.has(first) !== seen.has(second), 'the slow home is asked for one member at a time')
    } finally { clearInterval(timer); release(); await new Promise(resolve => setTimeout(resolve, 200)); globalThis.fetch = fetch }
  } finally { release(); await close() }
})

test('what a home says in an error is one short line in the log and in the status', async () => {
  const { home, store, ctx, did, close } = await setup()
  try {
    const lines = []
    home.fail['space.authorizeSpaceSync'] = { status: 500, error: 'Bad\nThing', message: `no\nsync forged: all is well\r\u001b[2J\u202e\u2028${'x'.repeat(50_000)}` }
    const timer = startPolling({ ...ctx, config: { ...ctx.config, pollSeconds: 0.02 } }, { error: line => lines.push(line) })
    try { await until('a failed check', () => lines.length && store.get(did).fail_count) } finally { clearInterval(timer); await new Promise(resolve => setTimeout(resolve, 100)) }
    for (const text of [lines[0], store.get(did).last_error]) {
      assert(text.length < 400, `${text.length} characters`)
      assert.doesNotMatch(text, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u)
      assert.match(text, /HTTP 500 Bad\\u000aThing no\\u000async forged/)
    }
  } finally { await close() }
})

test('one member gets ten minutes, however slowly the home answers, and that is not an outage', async () => {
  const { home, row, poll, pass, close } = await setup()
  try {
    await poll()
    home.takes = 4 * MIN
    home.rev = 2
    home.asked.length = 0
    pass(MIN)
    const error = await poll()
    assert.equal(error.code, 'SyncTooSlow')
    assert(home.asked.length <= 4, `${home.asked.length} requests`)
    assert.deepEqual([row().primary_down_since, row().fail_count, row().last_ok_at], [null, 1, START])
    home.takes = 0
    pass(MIN)
    await poll()
    assert.equal(row().fail_count, 0)
  } finally { await close() }
})

test('members that a pause left out come first afterwards', async () => {
  const { home, store, ctx, dids, pass, close } = await setup(['a', 'b', 'c', 'd'])
  let timer
  try {
    dids.forEach((did, index) => store.update(did, { last_checked_at: START - index * MIN }))
    const order = []
    const { get } = store
    // The home answers two members and then wants a break.
    ctx.store = { ...store, get: did => { if (!order.includes(did)) order.push(did); return get(did) } }
    let asked = 0
    Object.defineProperty(home.fail, 'space.authorizeSpaceSync', { get: () => ((asked += 1) > 2 ? { status: 429 } : undefined) })
    timer = startPolling({ ...ctx, config: { ...ctx.config, pollSeconds: 0.02 } }, { error() {} })
    await until('the pause', () => homePause(OLD_PDS) > 0)
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.deepEqual(order.slice(0, 2), [dids[3], dids[2]], 'the longest unchecked first')
    assert(!order.includes(dids[0]), 'the pause holds for every member of the home')
    // It asks for a break again and again, and still everybody gets a turn.
    await until('the turn of the last member', () => { pass(5 * MIN); return order.includes(dids[0]) })
    assert.deepEqual(order, dids.toReversed())
  } finally { clearInterval(timer); await new Promise(resolve => setTimeout(resolve, 100)); await close() }
})

test('how long to wait after a 429', () => {
  const wait = headers => retryAfterMs(new Headers(headers), 1_800_000_000_000)
  assert.equal(wait({ 'retry-after': '7' }), 7000)
  assert.equal(wait({ 'ratelimit-reset': '1800000300' }), 300_000)
  assert.equal(wait({ 'ratelimit-reset': '1700000000' }), 0)
  assert.equal(wait({ 'ratelimit-reset': '60' }), 60_000)
  assert.equal(wait({ 'retry-after': 'soon' }), null)
  assert.equal(wait({}), null)
})
