import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { HttpError, jfetch } from './common.mjs'
import { openStore } from './store.mjs'
import { acquireMemberLock, assessCopy, checkTakeoverAllowed, classifyProbeError, probeSeveralTimes, withMemberLock } from './takeover-guard.mjs'

const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const MIN = 60_000
const NOW = Date.UTC(2026, 11, 1, 12, 0, 0)
const limits = { now: NOW, minDownMs: 30 * MIN, maxGapMs: 15 * MIN }
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'odp-guard-'))
const answered = status => Object.assign(new HttpError(status, `HTTP ${status}`), { answered: true })
const refused = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) })
const timeout = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
const noSleep = () => Promise.resolve()

test('only failed connections and timeouts are down; any HTTP answer, also a 500, means alive', async () => {
  assert.deepEqual(classifyProbeError(answered(500)), { state: 'answered', status: 500 })
  assert.deepEqual(classifyProbeError(answered(404)), { state: 'answered', status: 404 })
  assert.equal(classifyProbeError(refused()).state, 'down')
  assert.equal(classifyProbeError(timeout()).state, 'down')
  assert.equal(classifyProbeError(Object.assign(new Error('x'), { code: 'EHOSTUNREACH' })).state, 'down')
  // a server whose certificate is bad is running: alive but broken
  assert.equal(classifyProbeError(Object.assign(new Error('x'), { code: 'CERT_HAS_EXPIRED' })).state, 'answered')
  // not knowing is never "dead": a refused address or a bug is thrown
  assert.throws(() => classifyProbeError(new HttpError(400, 'The primary home resolves to a non-public address')), /non-public/)
  assert.throws(() => classifyProbeError(new Error('something else')), /something else/)
})

test('several probes spread over time: one answer stops them, only all failures count as down', async () => {
  const sleeps = []
  const sleep = ms => { sleeps.push(ms); return Promise.resolve() }
  const script = steps => { let i = 0; return async () => { const step = steps[i++]; if (step instanceof Error) throw step } }
  const allDown = await probeSeveralTimes(script([refused(), timeout(), refused()]), { count: 3, gapMs: 4000, sleep })
  assert.equal(allDown.state, 'down')
  assert.equal(allDown.attempts, 3)
  assert.deepEqual(sleeps, [4000, 4000])
  const flaps = await probeSeveralTimes(script([refused(), answered(500)]), { count: 3, gapMs: 1, sleep: noSleep })
  assert.deepEqual([flaps.state, flaps.status, flaps.attempts], ['answered', 500, 2])
  const fine = await probeSeveralTimes(script([undefined]), { count: 3, gapMs: 1, sleep: noSleep })
  assert.deepEqual([fine.state, fine.attempts], ['ok', 1])
  await assert.rejects(probeSeveralTimes(script([refused(), new Error('plc is broken')]), { count: 3, gapMs: 1, sleep: noSleep }), /plc is broken/)
})

test('probing a real server: a 500 is alive, a closed port is down', async () => {
  const server = http.createServer((req, res) => { res.statusCode = 500; res.end('{"error":"InternalServerError"}') })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const alive = await probeSeveralTimes(() => jfetch(`http://127.0.0.1:${port}/xrpc/_health`, { timeout: 2000 }), { count: 2, gapMs: 1 })
    assert.deepEqual([alive.state, alive.status], ['answered', 500])
  } finally { await new Promise(resolve => server.close(resolve)) }
  const dead = await probeSeveralTimes(() => jfetch(`http://127.0.0.1:${port}/xrpc/_health`, { timeout: 2000 }), { count: 3, gapMs: 1 })
  assert.deepEqual([dead.state, dead.attempts], ['down', 3])
})

const down = { state: 'down', attempts: 3 }
const row = extra => ({ last_synced_at: NOW - 20 * 24 * 60 * MIN, last_ok_at: NOW - 31 * MIN, primary_down_since: NOW - 31 * MIN + 60_000, ...extra })

test('without --force a takeover needs failed probes, a long enough recorded outage and a current copy', () => {
  const ok = checkTakeoverAllowed({ probe: down, e: row({ primary_down_since: NOW - 45 * MIN, last_ok_at: NOW - 46 * MIN }), ...limits })
  assert.equal(ok.copy.old, false)
  const code = (probe, e, extra = {}) => { try { checkTakeoverAllowed({ probe, e, ...limits, ...extra }) } catch (error) { return error.code } return 'allowed' }
  assert.equal(code({ state: 'ok', attempts: 1 }, row()), 'PrimaryAlive')
  assert.equal(code({ state: 'answered', status: 500, attempts: 1 }, row()), 'PrimaryAlive')
  assert.equal(code(down, row({ primary_down_since: null })), 'PrimaryNotRecordedDown')
  assert.equal(code(down, row({ primary_down_since: NOW - 10 * MIN, last_ok_at: NOW - 11 * MIN })), 'PrimaryNotDownLongEnough')
})

test('--force passes a live or recently down primary but never an old copy', () => {
  const code = (probe, e, extra = {}) => { try { checkTakeoverAllowed({ probe, e, ...limits, ...extra }) } catch (error) { return error.code } return 'allowed' }
  const recent = row({ primary_down_since: NOW - 2 * MIN, last_ok_at: NOW - 3 * MIN })
  assert.equal(code({ state: 'answered', status: 500, attempts: 1 }, recent, { force: true }), 'allowed')
  assert.equal(code(down, row({ primary_down_since: null, last_ok_at: NOW - 60_000 }), { force: true }), 'allowed')
  const oldCopy = row({ primary_down_since: NOW - 60 * MIN, last_ok_at: NOW - 5 * 24 * 60 * MIN })
  assert.equal(code(down, oldCopy), 'CopyIsOld')
  assert.equal(code(down, oldCopy, { force: true }), 'CopyIsOld')
  assert.equal(code(down, oldCopy, { acceptOldCopy: true }), 'allowed')
  assert.equal(code(down, oldCopy, { force: true, acceptOldCopy: true }), 'allowed')
})

test('a member who changed nothing for weeks still has a current copy', () => {
  const quiet = row({ last_synced_at: NOW - 60 * 24 * 60 * MIN, last_ok_at: NOW - 61 * MIN, primary_down_since: NOW - 60 * MIN })
  const copy = assessCopy(quiet, limits)
  assert.equal(copy.old, false)
  assert.equal(copy.gapBeforeOutageMs, MIN)
})

test('a copy that stopped being confirmed before the outage is old; one never confirmed cannot be told', () => {
  const stale = assessCopy(row({ last_ok_at: NOW - 6 * 60 * MIN, primary_down_since: NOW - 40 * MIN }), limits)
  assert.equal(stale.old, true)
  assert.equal(stale.gapBeforeOutageMs, 320 * MIN)
  assert.equal(assessCopy(row({ last_ok_at: null }), limits).old, true)
  // when the home was never recorded down (a forced takeover), the copy is measured against now
  assert.equal(assessCopy(row({ primary_down_since: null, last_ok_at: NOW - 3 * 60 * MIN }), limits).old, true)
})

test('a store made before last_ok_at existed is upgraded; a row whose last check did not fail was current then', () => {
  const dir = tmp()
  try {
    fs.mkdirSync(path.join(dir, 'copies'), { recursive: true })
    const old = new DatabaseSync(path.join(dir, 'standby.sqlite'))
    old.exec(`CREATE TABLE enrollments (
      did TEXT PRIMARY KEY, app_id TEXT NOT NULL, status TEXT NOT NULL, rotation_key TEXT NOT NULL, rotation_did TEXT NOT NULL,
      recovery_key TEXT NOT NULL, delivery_jwk TEXT NOT NULL, shared_apps TEXT NOT NULL DEFAULT '[]', handle TEXT, primary_pds TEXT,
      created_at INTEGER NOT NULL, activated_at INTEGER, last_rev TEXT, last_repo_rev TEXT, last_synced_at INTEGER, last_checked_at INTEGER,
      record_count INTEGER NOT NULL DEFAULT 0, blob_count INTEGER NOT NULL DEFAULT 0, byte_count INTEGER NOT NULL DEFAULT 0,
      digest TEXT, fail_count INTEGER NOT NULL DEFAULT 0, last_error TEXT, primary_down_since INTEGER, takeover_state TEXT, takeover_result TEXT);
    INSERT INTO enrollments (did, app_id, status, rotation_key, rotation_did, recovery_key, delivery_jwk, created_at, last_checked_at, fail_count)
      VALUES ('a', 'x', 'active', 'k', 'd', 'r', '{}', 1, 500, 0), ('b', 'x', 'active', 'k', 'd', 'r', '{}', 1, 600, 3);`)
    old.close()
    const store = openStore(dir)
    assert.equal(store.get('a').last_ok_at, 500)
    assert.equal(store.get('b').last_ok_at, null)
    store.update('b', { last_ok_at: 700 })
    assert.equal(openStore(dir).get('b').last_ok_at, 700)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

// ---- the per-member lock, with real processes -------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url))
function holder(dataDir, memberDid) {
  const code = `import(${JSON.stringify(path.join(here, 'takeover-guard.mjs'))}).then(m => { m.acquireMemberLock(${JSON.stringify(dataDir)}, ${JSON.stringify(memberDid)}); console.log('LOCKED'); setInterval(() => {}, 1000) }).catch(e => { console.log('FAILED ' + e.code); process.exit(3) })`
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] })
  const first = new Promise((resolve, reject) => {
    let out = ''
    child.stdout.on('data', chunk => { out += chunk; if (/LOCKED|FAILED/.test(out)) resolve(out.trim()) })
    child.on('exit', () => resolve(out.trim() || 'EXITED'))
    child.on('error', reject)
  })
  return { child, first, exited: new Promise(resolve => child.on('exit', (code, signal) => resolve({ code, signal }))) }
}

test('a second run for the same member fails at once, changes nothing, and another member is not blocked', async () => {
  const dir = tmp()
  const a = holder(dir, did)
  try {
    assert.equal(await a.first, 'LOCKED')
    const started = Date.now()
    assert.throws(() => acquireMemberLock(dir, did), error => error.code === 'TakeoverBusy' && error.status === 409 && /Another takeover or abort/.test(error.message))
    assert.ok(Date.now() - started < 1000, 'it must fail at once, not wait')
    let ran = false
    await assert.rejects(withMemberLock(dir, did, async () => { ran = true }), /Another takeover/)
    assert.equal(ran, false)
    // a second real process fails too
    const b = holder(dir, did)
    assert.equal(await b.first, 'FAILED TakeoverBusy')
    await b.exited
    // another member has its own lock
    const other = acquireMemberLock(dir, 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb')
    other.release()
  } finally { a.child.kill('SIGKILL'); await a.exited; fs.rmSync(dir, { recursive: true, force: true }) }
})

test('a run that was killed leaves no lock behind and can be resumed', async () => {
  const dir = tmp()
  const a = holder(dir, did)
  try {
    assert.equal(await a.first, 'LOCKED')
    assert.throws(() => acquireMemberLock(dir, did), /Another takeover/)
    a.child.kill('SIGKILL')
    assert.equal((await a.exited).signal, 'SIGKILL')
    const lock = acquireMemberLock(dir, did)
    lock.release()
    // and it can be taken again and again
    acquireMemberLock(dir, did).release()
  } finally { a.child.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }) }
})

test('the lock is released when the task throws', async () => {
  const dir = tmp()
  try {
    await assert.rejects(withMemberLock(dir, did, async () => { throw new Error('the run failed') }), /the run failed/)
    acquireMemberLock(dir, did).release()
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
