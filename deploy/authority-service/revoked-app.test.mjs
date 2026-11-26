// Drives the real server.mjs over HTTP: an app taken out of the partners file gets no read credential,
// even though its feed token is still in the database. The @atproto packages are stood in for by empty
// modules because a refused request never reaches them.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { registerFeedClient } from '../cherry-seed/feed-client.mjs'

const here = path.dirname(new URL(import.meta.url).pathname)
const sha = (text) => createHash('sha256').update(text).digest('hex')
const partner = (id) => ({ type: 'http-adult', name: id, origin: `https://${id}.example.test`, verifyUrl: `https://${id}.example.test/verify`, secret: 'secret' })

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
async function startService(dir, partnersFile, db) {
  const port = await freePort()
  const child = spawn('node', [path.join(dir, 'server.mjs')], {
    cwd: dir, stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      PATH: process.env.PATH, ODP_ADMISSION_PORT: String(port), ODP_PDS_URL: 'http://127.0.0.1:9', ODP_SPACE_URI: 'at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/space/x/main',
      ODP_SPACE_AUTHORITY_DID: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', ODP_SPACE_AUTHORITY_PASSWORD: 'p', PDS_ADMIN_PASSWORD: 'p',
      ODP_ADMISSION_DB: db, ODP_HOME_APP_ID: 'alpha',
      ...(partnersFile ? { ODP_PARTNERS_FILE: partnersFile } : {
        ODP_APP_ID: 'alpha', ODP_APP_ORIGIN: 'https://alpha.example.test', ODP_APP_SUPABASE_URL: 'https://supabase.example.test',
        ODP_APP_SUPABASE_PUBLIC_KEY: 'public', ODP_APP_SUPABASE_SERVICE_KEY: 'service',
      }),
    },
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })
  for (let i = 0; i < 100; i += 1) {
    if (child.exitCode !== null) throw Error(`service stopped: ${stderr}`)
    try { const r = await fetch(`http://127.0.0.1:${port}/v1/apps`); if (r.ok) return { port, child }; } catch {}
    await new Promise((r) => setTimeout(r, 100))
  }
  child.kill(); throw Error('service did not start')
}

test('an app taken out of the partners file gets no read credential, before and after a restart', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-revoked-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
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
    } finally { child.kill() }
  }
})

test('a feed token deleted at the lab home gets a 403 after a restart', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-home-revoked-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  copyService(path.join(dir, 'svc'))
  const db = path.join(dir, 'admission.sqlite')
  const markerFile = path.join(dir, 'space.json')
  // The service owns the feed_clients schema: start it once so it creates the table, then register.
  const first = await startService(path.join(dir, 'svc'), undefined, db)
  first.child.kill()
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
  } finally { running.child.kill() }

  const edit = new DatabaseSync(db)
  edit.prepare('DELETE FROM feed_clients WHERE id = ?').run('alpha')
  edit.close()
  fs.writeFileSync(markerFile, '{}')
  registerFeedClient({ dbFile: db, appId: 'alpha', token: 'token-alpha', markerFile })
  running = await startService(path.join(dir, 'svc'), undefined, db)
  try {
    for (const route of [credential, space]) assert.equal((await call(running.port, ...route)).status, 403, route[0])
  } finally { running.child.kill() }
})

test('an app taken out of the partners file is refused at once, without a restart', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-live-revoked-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  copyService(path.join(dir, 'svc'))
  const db = path.join(dir, 'admission.sqlite')
  const partnersFile = path.join(dir, 'partners.json')
  fs.writeFileSync(partnersFile, JSON.stringify({ alpha: partner('alpha'), beta: partner('beta') }))
  const conn = new DatabaseSync(db)
  conn.exec('CREATE TABLE feed_clients (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL)')
  for (const id of ['alpha', 'beta']) conn.prepare('INSERT INTO feed_clients VALUES (?,?)').run(id, sha(`token-${id}`))
  conn.close()
  const { port, child } = await startService(path.join(dir, 'svc'), partnersFile, db)
  t.after(() => child.kill())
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
