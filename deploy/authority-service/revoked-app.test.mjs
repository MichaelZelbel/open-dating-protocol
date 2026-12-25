// Drives the real server.mjs over HTTP: an app taken out of the partners file gets no read credential,
// even though its feed token is still in the database. The @atproto packages are stood in for by empty
// modules because a refused request never reaches them.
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
import { registerFeedClient } from '../cherry-seed/feed-client.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const sha = (text) => createHash('sha256').update(text).digest('hex')
const partner = (id) => ({ type: 'http-adult', name: id, origin: `https://${id}.example.test`, verifyUrl: `https://${id}.example.test/verify`, secret: 'secret' })
const services = new Map()

function testDirectory(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const children = new Set()
  services.set(dir, children)
  t.after(async () => {
    await Promise.all([...children].map(stopService))
    services.delete(dir)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

async function stopService(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const closed = once(child, 'close')
  child.kill()
  await closed
}

async function freePort() {
  return new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
}

function copyService(dir) {
  fs.cpSync(here, dir, { recursive: true, filter: (name) => !name.endsWith('.test.mjs') && !name.split(path.sep).includes('node_modules') })
  const stub = (pkg, source) => { const d = path.join(dir, 'node_modules', '@atproto', pkg); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'package.json'), '{"name":"x","type":"module","main":"index.js"}'); fs.writeFileSync(path.join(d, 'index.js'), source) }
  stub('crypto', 'export class P256Keypair {}\nexport const verifySignature = () => false')
  stub('space', 'const no = () => { throw Error("not reached") }\nexport const createSpaceSigHeaders = no, isP256DidKey = () => true, parseSpaceToken = no, verifySpaceToken = no, spaceHostAud = no')
}

// Without a partners file the service runs as the lab home does: one app, described by ODP_APP_* settings.
async function startService(dir, partnersFile, db, { pds = 'http://127.0.0.1:9', preload } = {}) {
  const port = await freePort()
  const child = spawn(process.execPath, [...(preload ? ['--import', pathToFileURL(preload).href] : []), path.join(dir, 'server.mjs')], {
    cwd: dir, stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      PATH: process.env.PATH, ODP_ADMISSION_PORT: String(port), ODP_PDS_URL: pds, ODP_SPACE_URI: 'at:space/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/x/main',
      ODP_SPACE_AUTHORITY_DID: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', ODP_SPACE_AUTHORITY_PASSWORD: 'p', PDS_ADMIN_PASSWORD: 'p',
      ODP_ADMISSION_DB: db, ODP_HOME_APP_ID: 'alpha',
      ...(partnersFile ? { ODP_PARTNERS_FILE: partnersFile } : {
        ODP_APP_ID: 'alpha', ODP_APP_ORIGIN: 'https://alpha.example.test', ODP_APP_SUPABASE_URL: 'https://supabase.example.test',
        ODP_APP_SUPABASE_PUBLIC_KEY: 'public', ODP_APP_SUPABASE_SERVICE_KEY: 'service',
      }),
    },
  })
  const children = services.get(path.dirname(dir))
  children.add(child)
  child.once('close', () => children.delete(child))
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })
  for (let i = 0; i < 100; i += 1) {
    if (child.exitCode !== null) throw Error(`service stopped: ${stderr}`)
    try { const r = await fetch(`http://127.0.0.1:${port}/v1/apps`); if (r.ok) return { port, child }; } catch {}
    await new Promise((r) => setTimeout(r, 100))
  }
  await stopService(child)
  throw Error('service did not start')
}

test('an app taken out of the partners file gets no read credential, before and after a restart', async (t) => {
  const dir = testDirectory(t, 'odp-revoked-')
  copyService(path.join(dir, 'svc'))
  const db = path.join(dir, 'admission.sqlite')
  const partnersFile = path.join(dir, 'partners.json')
  const conn = new DatabaseSync(db)
  conn.exec('CREATE TABLE feed_clients (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL)')
  for (const id of ['alpha', 'beta']) conn.prepare('INSERT INTO feed_clients VALUES (?,?)').run(id, sha(`token-${id}`))
  conn.close()
  const call = (port, token, route, client, body = {}) => fetch(`http://127.0.0.1:${port}${route}`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(client ? { 'x-odp-client': client } : {}) }, body: JSON.stringify(body),
  })
  const routes = [
    ['/v1/space/credential', { credentialKey: 'did:key:zDnaeXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX' }],
    ['/v1/intimate-space', { ownerDid: 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb' }],
  ]
  for (const stage of ['listed', 'revoked']) {
    fs.writeFileSync(partnersFile, JSON.stringify(stage === 'listed' ? { alpha: partner('alpha'), beta: partner('beta') } : { alpha: partner('alpha') }))
    const { port, child } = await startService(path.join(dir, 'svc'), partnersFile, db)
    try {
      for (const [route, body] of routes) {
        for (const client of [undefined, 'beta']) {
          const response = await call(port, 'token-beta', route, client, body)
          if (stage === 'revoked') assert.equal(response.status, 403, `${stage} ${route} ${client}`)
          else if (route === '/v1/space/credential') assert.ok(response.status !== 401 && response.status !== 403, `${stage} ${route} ${client}: ${response.status}`)
        }
      }
      // the app still listed is not affected by the other's revocation
      const ok = await call(port, 'token-alpha', '/v1/space/credential', undefined, routes[0][1])
      assert.ok(ok.status !== 401 && ok.status !== 403, `alpha ${ok.status}`)
    } finally { await stopService(child) }
  }
})

test('a feed token deleted at the lab home gets a 403 after a restart', async (t) => {
  const dir = testDirectory(t, 'odp-home-revoked-')
  copyService(path.join(dir, 'svc'))
  const db = path.join(dir, 'admission.sqlite')
  const markerFile = path.join(dir, 'space.json')
  // The service owns the feed_clients schema: start it once so it creates the table, then register.
  const first = await startService(path.join(dir, 'svc'), undefined, db)
  await stopService(first.child)
  registerFeedClient({ dbFile: db, appId: 'alpha', token: 'token-alpha', markerFile })
  const call = (port, route, body) => fetch(`http://127.0.0.1:${port}${route}`, {
    method: 'POST', headers: { authorization: 'Bearer token-alpha', 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const credential = ['/v1/space/credential', { credentialKey: 'did:key:zDnaeXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX' }]
  const space = ['/v1/intimate-space', { ownerDid: 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb' }]
  let running = await startService(path.join(dir, 'svc'), undefined, db)
  try {
    const before = await call(running.port, ...credential)
    assert.ok(before.status !== 401 && before.status !== 403, `before ${before.status}`)
  } finally { await stopService(running.child) }

  const edit = new DatabaseSync(db)
  edit.prepare('DELETE FROM feed_clients WHERE id = ?').run('alpha')
  edit.close()
  fs.writeFileSync(markerFile, '{}')
  registerFeedClient({ dbFile: db, appId: 'alpha', token: 'token-alpha', markerFile })
  running = await startService(path.join(dir, 'svc'), undefined, db)
  try {
    for (const route of [credential, space]) assert.equal((await call(running.port, ...route)).status, 403, route[0])
  } finally { await stopService(running.child) }
})

test('an app taken out of the partners file is refused at once, without a restart', async (t) => {
  const dir = testDirectory(t, 'odp-live-revoked-')
  copyService(path.join(dir, 'svc'))
  const db = path.join(dir, 'admission.sqlite')
  const partnersFile = path.join(dir, 'partners.json')
  fs.writeFileSync(partnersFile, JSON.stringify({ alpha: partner('alpha'), beta: partner('beta') }))
  const conn = new DatabaseSync(db)
  conn.exec('CREATE TABLE feed_clients (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL)')
  for (const id of ['alpha', 'beta']) conn.prepare('INSERT INTO feed_clients VALUES (?,?)').run(id, sha(`token-${id}`))
  conn.close()
  const { port } = await startService(path.join(dir, 'svc'), partnersFile, db)
  const call = (token, route, body) => fetch(`http://127.0.0.1:${port}${route}`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  }).then((r) => r.status)
  const credential = ['/v1/space/credential', { credentialKey: 'did:key:zDnaeXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX' }]
  const space = ['/v1/intimate-space', { ownerDid: 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb' }]
  assert.ok(![401, 403].includes(await call('token-beta', ...credential)))

  fs.writeFileSync(partnersFile, JSON.stringify({ alpha: partner('alpha') }))
  for (const route of [credential, space]) assert.equal(await call('token-beta', ...route), 403, route[0])
  assert.ok(![401, 403].includes(await call('token-alpha', ...credential)))

  fs.writeFileSync(partnersFile, '{not json')
  for (const route of [credential, space]) assert.equal(await call('token-alpha', ...route), 503, route[0])
})

// A stand-in for the dating client's sign-in check (the service insists on https) and for the PDS's invite call.
function verifyPreload(dir, { age } = { age: 30 }) {
  const file = path.join(dir, 'verify-preload.mjs')
  fs.writeFileSync(file, `import assert from 'node:assert/strict'
const real = globalThis.fetch
const account = ${JSON.stringify({ age, adult_confirmed_at: 'confirmed', consent_at: 'confirmed', person_id: 'p-1' })}
const verified = ${JSON.stringify({ subject: 'user-1', age, emailConfirmed: true, adultConfirmed: true, consent: true })}
globalThis.fetch = (url, options) => {
  const target = new URL(url)
  if (!target.hostname.endsWith('.example.test')) return real(url, options)
  assert.equal(options.redirect, 'error')
  if (options.headers.authorization === 'Bearer expired') {
    return Promise.resolve(Response.json({ message: 'Internal upstream error details' }, { status: 401 }))
  }
  if (target.pathname === '/verify') return Promise.resolve(Response.json(verified))
  if (target.pathname === '/auth/v1/user') return Promise.resolve(Response.json({ id: 'user-1', email_confirmed_at: 'confirmed' }))
  if (target.pathname === '/rest/v1/accounts') return Promise.resolve(Response.json([account]))
  throw Error('Unexpected app endpoint')
}
`)
  return file
}
async function fakePds(handler) {
  const calls = { n: 0 }
  const server = http.createServer(async (req, res) => {
    req.resume()
    if (req.url !== '/xrpc/com.atproto.server.createInviteCode') { res.writeHead(404); res.end('{}'); return }
    calls.n += 1
    await handler(res, calls.n)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { calls, server, url: `http://127.0.0.1:${server.address().port}` }
}
const invite = (port, client = 'alpha', token = 'jwt') => fetch(`http://127.0.0.1:${port}/v1/invites`, {
  method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-odp-client': client }, body: '{}',
})

test('both adult adapters require a verified whole-number age', async (t) => {
  const dir = testDirectory(t, 'odp-verified-ages-')
  copyService(path.join(dir, 'svc'))
  const pds = await fakePds((res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"code":"c-1"}') })
  t.after(() => pds.server.close())
  const partnersFile = path.join(dir, 'partners.json')
  fs.writeFileSync(partnersFile, JSON.stringify({
    alpha: partner('alpha'),
    beta: { type: 'supabase-adult', origin: 'https://beta.example.test', url: 'https://supabase.example.test', publicKey: 'public', serviceKey: 'service' },
  }))
  for (const [age, expected] of [[undefined, 403], ['unknown', 403], [17, 403], [18, 200]]) {
    const { port, child } = await startService(path.join(dir, 'svc'), partnersFile, path.join(dir, 'a.sqlite'), { pds: pds.url, preload: verifyPreload(dir, { age }) })
    try {
      for (const client of ['alpha', 'beta']) assert.equal((await invite(port, client)).status, expected, `${client} age ${age}`)
      if (age === 18) {
        const response = await invite(port, 'alpha', 'expired')
        assert.equal(response.status, 401)
        assert.deepEqual(await response.json(), { error: 'Upstream request failed' })
      }
    } finally { await stopService(child) }
  }
  assert.equal(pds.calls.n, 2)
})

test('a dating client taken out of the partners file can no longer mint invites, without a restart', async (t) => {
  const dir = testDirectory(t, 'odp-invite-revoked-')
  copyService(path.join(dir, 'svc'))
  const pds = await fakePds((res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"code":"c-1"}') })
  t.after(() => pds.server.close())
  const partnersFile = path.join(dir, 'partners.json')
  fs.writeFileSync(partnersFile, JSON.stringify({ alpha: partner('alpha'), beta: partner('beta') }))
  const { port, child } = await startService(path.join(dir, 'svc'), partnersFile, path.join(dir, 'a.sqlite'), { pds: pds.url, preload: verifyPreload(dir) })
  assert.equal((await invite(port, 'beta')).status, 200)
  fs.writeFileSync(partnersFile, JSON.stringify({ alpha: partner('alpha') }))
  assert.equal((await invite(port, 'beta')).status, 403)
  assert.equal((await invite(port, 'alpha')).status, 200)
  // an unreadable file is a 503 answer, never a crash
  fs.writeFileSync(partnersFile, '{not json')
  assert.equal((await invite(port, 'alpha')).status, 503)
  assert.equal((await fetch(`http://127.0.0.1:${port}/v1/apps`)).status, 503)
  assert.equal(child.exitCode, null)
  fs.writeFileSync(partnersFile, JSON.stringify({ alpha: partner('alpha') }))
  assert.equal((await invite(port, 'alpha')).status, 200)
})

test('a request body that is not a JSON object gets 400, not 500', async (t) => {
  const dir = testDirectory(t, 'odp-body-')
  copyService(path.join(dir, 'svc'))
  const { port } = await startService(path.join(dir, 'svc'), undefined, path.join(dir, 'a.sqlite'))
  for (const body of ['null', '5', '[1]', '"x"']) {
    const r = await fetch(`http://127.0.0.1:${port}/v1/space/credential`, { method: 'POST', headers: { authorization: 'Bearer x', 'content-type': 'application/json' }, body })
    assert.equal(r.status, 400, body)
  }
})

test('parallel invite requests from one account cannot pass the daily limit, and a failed invite gives its place back', async (t) => {
  const dir = testDirectory(t, 'odp-invite-race-')
  copyService(path.join(dir, 'svc'))
  let fail = false
  const pds = await fakePds(async (res, n) => {
    await new Promise((r) => setTimeout(r, 200))
    if (fail) { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{}'); return }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ code: `c-${n}` }))
  })
  t.after(() => pds.server.close())
  const partnersFile = path.join(dir, 'partners.json')
  fs.writeFileSync(partnersFile, JSON.stringify({ alpha: partner('alpha') }))
  const { port } = await startService(path.join(dir, 'svc'), partnersFile, path.join(dir, 'a.sqlite'), { pds: pds.url, preload: verifyPreload(dir) })
  const statuses = (await Promise.all(Array.from({ length: 12 }, () => invite(port)))).map((r) => r.status)
  assert.equal(statuses.filter((s) => s === 200).length, 5, statuses.join())
  assert.equal(statuses.filter((s) => s === 429).length, 7, statuses.join())
  assert.equal(pds.calls.n, 5)
})

test('an invite that fails at the PDS does not use up the daily limit', async (t) => {
  const dir = testDirectory(t, 'odp-invite-fail-')
  copyService(path.join(dir, 'svc'))
  let fail = true
  const pds = await fakePds(async (res) => {
    if (fail) { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{}'); return }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"code":"c"}')
  })
  t.after(() => pds.server.close())
  const partnersFile = path.join(dir, 'partners.json')
  fs.writeFileSync(partnersFile, JSON.stringify({ alpha: partner('alpha') }))
  const { port } = await startService(path.join(dir, 'svc'), partnersFile, path.join(dir, 'a.sqlite'), { pds: pds.url, preload: verifyPreload(dir) })
  for (let i = 0; i < 6; i += 1) assert.equal((await invite(port)).status, 502)
  fail = false
  for (let i = 0; i < 5; i += 1) assert.equal((await invite(port)).status, 200, `invite ${i}`)
  assert.equal((await invite(port)).status, 429)
})

test('an app taken out of the partners file disappears from the app list and its client metadata without a restart', async (t) => {
  const dir = testDirectory(t, 'odp-apps-revoked-')
  copyService(path.join(dir, 'svc'))
  const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' })
  const listed = (id) => ({ ...partner(id), profilePublicJwk: { ...jwk, kid: id } })
  const partnersFile = path.join(dir, 'partners.json')
  fs.writeFileSync(partnersFile, JSON.stringify({ alpha: listed('alpha'), beta: listed('beta') }))
  const { port } = await startService(path.join(dir, 'svc'), partnersFile, path.join(dir, 'a.sqlite'))
  const get = (route) => fetch(`http://127.0.0.1:${port}${route}`)
  const ids = async () => (await (await get('/v1/apps')).json()).apps.map((a) => a.id).sort()
  assert.deepEqual(await ids(), ['alpha', 'beta'])
  assert.equal((await get('/v1/apps/beta/client-metadata.json')).status, 200)
  fs.writeFileSync(partnersFile, JSON.stringify({ alpha: listed('alpha') }))
  assert.deepEqual(await ids(), ['alpha'])
  assert.equal((await get('/v1/apps/beta/client-metadata.json')).status, 404)
  assert.equal((await get('/v1/apps/alpha/client-metadata.json')).status, 200)
})
