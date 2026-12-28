import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { openStore } from './store.mjs'
import { abortTakeover, takeover, takeoverPlan } from './takeover.mjs'
import { acquireMemberLock } from './takeover-guard.mjs'

// takeoverPlan, takeover and abortTakeover against a local stand-in for the PLC directory and the accounts
// service. The primary home itself is replaced by `ctx.probePrimary`, so nothing leaves this machine.

const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const rotationDid = 'did:key:zStandbyRotation'
const MIN = 60_000
const NOW = Date.UTC(2026, 11, 1, 12, 0, 0)

async function setup({ plcFails = false, row = {}, pds = 'https://primary.example' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-plan-'))
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    if (plcFails && req.url.startsWith('/plc/')) { res.statusCode = 500; return res.end('{"error":"Down"}') }
    if (req.url === `/plc/${did}`) return res.end(JSON.stringify({ service: [{ id: '#atproto_pds', serviceEndpoint: pds }], alsoKnownAs: [] }))
    if (req.url === `/plc/${did}/data`) return res.end(JSON.stringify({ rotationKeys: ['did:key:zMember', rotationDid], verificationMethods: { atproto: 'did:key:zSigning' } }))
    if (req.url === '/v1/apps') return res.end(JSON.stringify({ apps: [{ id: 'cherishly', clientId: 'https://cherishly.example/client.json' }] }))
    if (req.url.startsWith('/xrpc/com.atproto.admin.getAccountInfo?')) { res.statusCode = 400; return res.end('{"error":"NotFound","message":"Account not found"}') }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const store = openStore(dir)
  store.insert({
    did, app_id: 'cherishly', status: 'active', rotation_key: 'x', rotation_did: rotationDid, recovery_key: 'did:key:zr', delivery_jwk: '{}',
    created_at: 1, last_synced_at: NOW - 30 * 24 * 60 * MIN, last_checked_at: NOW - 50 * MIN, last_ok_at: NOW - 61 * MIN, primary_down_since: NOW - 60 * MIN,
    ...row,
  })
  const probes = []
  const ctx = {
    store, now: () => NOW,
    config: {
      dataDir: dir, plcUrl: `${origin}/plc`, accountsOrigin: origin, publicPds: 'https://standby.example', pdsHostname: 'standby.example', pds: origin, allowLocal: true,
      minPrimaryDownMinutes: 30, maxCopyGapMinutes: 15, probeGapSeconds: 0, keySecret: 'a'.repeat(32),
    },
    probes, result: { state: 'down', attempts: 3 },
    probePrimary: async () => { probes.push(1); if (ctx.result instanceof Error) throw ctx.result; return ctx.result },
  }
  const done = async () => { await new Promise(resolve => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }) }
  return { ctx, store, done }
}
const refusal = promise => promise.then(() => 'allowed', error => error.code ?? error.message)

test('plan: a home that answers with a 500 is alive, and needs --force', async () => {
  const { ctx, done } = await setup()
  try {
    ctx.result = { state: 'answered', status: 500, attempts: 1 }
    assert.equal(await refusal(takeoverPlan(ctx, did)), 'PrimaryAlive')
    const forced = await takeoverPlan(ctx, did, { force: true })
    assert.equal(forced.reachable, true)
  } finally { await done() }
})

test('plan: it shows how old the copy is and how long the home has been down', async () => {
  const { ctx, done } = await setup()
  try {
    const plan = await takeoverPlan(ctx, did)
    assert.equal(plan.reachable, false)
    assert.equal(plan.downForMs, 60 * MIN)
    assert.equal(plan.copy.lastChangedAt, NOW - 30 * 24 * 60 * MIN)
    assert.equal(plan.copy.gapBeforeOutageMs, MIN)
    assert.equal(plan.copy.old, false)
  } finally { await done() }
})

test('plan: the outage must have been recorded long enough, unless --force', async () => {
  const { ctx, done } = await setup({ row: { primary_down_since: NOW - 5 * MIN, last_ok_at: NOW - 6 * MIN } })
  try {
    assert.equal(await refusal(takeoverPlan(ctx, did)), 'PrimaryNotDownLongEnough')
    assert.equal(await refusal(takeoverPlan(ctx, did, { force: true })), 'allowed')
    ctx.config.minPrimaryDownMinutes = 0
    assert.equal(await refusal(takeoverPlan(ctx, did)), 'allowed')
  } finally { await done() }
})

test('plan: an old copy is refused, also with --force, unless --accept-old-copy', async () => {
  const { ctx, done } = await setup({ row: { last_ok_at: NOW - 3 * 24 * 60 * MIN } })
  try {
    assert.equal(await refusal(takeoverPlan(ctx, did)), 'CopyIsOld')
    assert.equal(await refusal(takeoverPlan(ctx, did, { force: true })), 'CopyIsOld')
    assert.equal(await refusal(takeoverPlan(ctx, did, { acceptOldCopy: true })), 'allowed')
  } finally { await done() }
})

test('plan: a failure to read the PLC directory stops the plan; it never counts as "the home is dead"', async () => {
  const { ctx, done } = await setup({ plcFails: true })
  try {
    assert.match(await refusal(takeoverPlan(ctx, did)), /HTTP 500|Down/)
    assert.deepEqual(ctx.probes, [])
    // and a probe that cannot tell (not a connection failure, not an answer) stops it as well
    const second = await setup()
    try {
      second.ctx.result = new Error('could not look the address up')
      assert.match(await refusal(takeoverPlan(second.ctx, did)), /could not look the address up/)
    } finally { await second.done() }
  } finally { await done() }
})

test('a takeover that moved the identity already resumes without being checked again', async () => {
  const { ctx, store, done } = await setup({ pds: 'https://standby.example' })
  try {
    store.update(did, { status: 'takeover-running', takeover_state: JSON.stringify({ step: 'identity' }), primary_down_since: null, last_ok_at: null })
    ctx.result = new Error('the primary must not be probed again')
    const plan = await takeoverPlan(ctx, did)
    assert.deepEqual(ctx.probes, [])
    assert.equal(plan.reachable, false)
  } finally { await done() }
})

test('a takeover that stopped before that asks the old home again, but not how long it was down or how old the copy is', async () => {
  const { ctx, store, done } = await setup()
  try {
    store.update(did, { status: 'takeover-running', takeover_state: JSON.stringify({ step: 'account', tempDid: 'did:key:zSigning' }), primary_down_since: null, last_ok_at: null, primary_pds: 'https://primary.example' })
    assert.equal(await refusal(takeoverPlan(ctx, did)), 'allowed')
    assert.equal(ctx.probes.length, 1)
    ctx.result = { state: 'ok', attempts: 1 }
    assert.equal(await refusal(takeoverPlan(ctx, did)), 'PrimaryAlive')
    assert.equal(await refusal(takeoverPlan(ctx, did, { force: true })), 'allowed')
  } finally { await done() }
})

test('run and abort fail at once while another run holds the member, and change nothing', async () => {
  const { ctx, store, done } = await setup()
  const lock = acquireMemberLock(ctx.config.dataDir, did)
  try {
    const before = JSON.stringify(store.get(did))
    assert.equal(await refusal(takeover(ctx, did)), 'TakeoverBusy')
    assert.equal(await refusal(abortTakeover(ctx, did)), 'TakeoverBusy')
    assert.deepEqual(ctx.probes, [])
    assert.equal(JSON.stringify(store.get(did)), before)
  } finally { lock.release(); await done() }
})
