// Drives the real server.mjs: a directory update and a withdrawal each tell the partner apps' webhooks to sync, and a
// refused one does not. The @atproto packages are stood in for by modules that accept any token, and one local server
// plays the PLC directory, the PDS and the app's Supabase, and receives the webhook.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const here = path.dirname(new URL(import.meta.url).pathname)
const publicJwk = { ...generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' }), kid: 'k1' }
const DID = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'

function copyService(dir) {
  fs.cpSync(here, dir, { recursive: true, filter: (name) => !name.endsWith('.test.mjs') && !name.split(path.sep).includes('node_modules') })
  const stub = (pkg, source) => { const d = path.join(dir, 'node_modules', '@atproto', pkg); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'package.json'), '{"name":"x","type":"module","main":"index.js"}'); fs.writeFileSync(path.join(d, 'index.js'), source) }
  // The partner's Supabase must be an https URL, so calls to it are redirected to the local stub server.
  fs.writeFileSync(path.join(dir, 'redirect-fetch.mjs'), `const real = globalThis.fetch
globalThis.fetch = (url, options) => real(String(url).replace('https://supabase.example.test', process.env.STUB_BASE), options)`)
  stub('crypto', 'export class P256Keypair { static async create() { return new P256Keypair() } did() { return "did:key:z" } }\nexport const verifySignature = () => true')
  stub('space', `const claims = (token) => ({ payload: { iss: ${JSON.stringify(DID)}, jti: token } })
export const parseSpaceToken = (kind, token) => claims(token), verifySpaceToken = async (kind, token) => claims(token), isP256DidKey = () => true
export const createSpaceSigHeaders = async () => ({ headers: {} }), spaceHostAud = () => 'aud'`)
}

function stubServer(webhookHits) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reply = (body) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
      if (req.url === '/hook') { webhookHits.push(req.headers.authorization); return reply({}) }
      if (req.url.startsWith('/did:plc:')) return reply({ id: DID, verificationMethod: [], service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.example.test' }] })
      if (req.url.startsWith('/auth/v1/user')) return reply({ id: 'u1', email_confirmed_at: 'x' })
      if (req.url.startsWith('/rest/v1/accounts')) return reply([{ age: 30, adult_confirmed_at: 'x', consent_at: 'x', person_id: 'p' }])
      if (req.url.includes('listRecords')) return reply({ records: [] })
      reply({ accessJwt: 'jwt', credential: 'credential' })
    }).listen(0, '127.0.0.1', () => resolve(server))
  })
}

async function startService(dir, stubPort) {
  const base = `http://127.0.0.1:${stubPort}`
  const port = await new Promise((resolve) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })
  const child = spawn('node', [path.join(dir, 'server.mjs')], {
    cwd: dir, stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      PATH: process.env.PATH, ODP_ADMISSION_PORT: String(port), ODP_PDS_URL: base, ODP_SPACE_URI: `at://${DID}/space/x/main`,
      ODP_SPACE_AUTHORITY_DID: DID, ODP_SPACE_AUTHORITY_PASSWORD: 'p', PDS_ADMIN_PASSWORD: 'p',
      ODP_ADMISSION_DB: path.join(dir, 'admission.sqlite'), ODP_ALLOW_LOCAL_PLC: 'true', ODP_PLC_URL: base, ODP_LAB_WRITER_PDS_URL: base,
      ODP_APP_ID: 'alpha', ODP_APP_NAME: 'Alpha', ODP_APP_PUBLIC_JWK: JSON.stringify(publicJwk), ODP_HOME_APP_ID: 'alpha', ODP_APP_ORIGIN: 'https://alpha.example.test', ODP_APP_SUPABASE_URL: 'https://supabase.example.test', STUB_BASE: base, NODE_OPTIONS: `--import=${path.join(dir, 'redirect-fetch.mjs')}`,
      ODP_APP_SUPABASE_PUBLIC_KEY: 'public', ODP_APP_SUPABASE_SERVICE_KEY: 'service', ODP_APP_WEBHOOK_URL: `${base}/hook`, ODP_APP_WEBHOOK_TOKEN: 'hook-token',
    },
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })
  for (let i = 0; i < 100; i += 1) {
    if (child.exitCode !== null) throw Error(`service stopped: ${stderr}`)
    try { if ((await fetch(`http://127.0.0.1:${port}/v1/apps`)).ok) return { port, child } } catch {}
    await new Promise((r) => setTimeout(r, 100))
  }
  child.kill(); throw Error('service did not start')
}

const settle = () => new Promise((r) => setTimeout(r, 1500))

test('a directory update and a withdrawal each push the partner webhooks; a refused update does not', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-push-'))
  const hits = []
  const stub = await stubServer(hits)
  t.after(() => { stub.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  copyService(path.join(dir, 'svc'))
  const svc = path.join(dir, 'svc')
  const stubPort = stub.address().port
  // The service creates its tables on first start; seed an active member and its grant, then start for real.
  ;(await startService(svc, stubPort)).child.kill()
  const seed = new DatabaseSync(path.join(svc, 'admission.sqlite'))
  seed.prepare("INSERT INTO memberships(did,admitted_at,status) VALUES (?,?, 'active')").run(DID, 1)
  seed.prepare('INSERT INTO admission_grants(sub,did,verified_at) VALUES (?,?,?)').run('alpha:u1', DID, 1)
  seed.close()
  const { port, child } = await startService(svc, stubPort)
  t.after(() => child.kill())
  const post = (route, body) => fetch(`http://127.0.0.1:${port}${route}`, {
    method: 'POST', headers: { authorization: 'Bearer user', 'content-type': 'application/json' }, body: JSON.stringify(body),
  }).then((r) => r.status)

  hits.length = 0
  assert.equal(await post('/v1/profile-directory', { mode: 'all', delegationToken: 'token-1' }), 200)
  await settle()
  assert.deepEqual(hits, ['Bearer hook-token'], 'directory update')

  hits.length = 0
  assert.equal(await post('/v1/profile-directory', { mode: 'all', delegationToken: 'token-1' }), 409)
  await settle()
  assert.deepEqual(hits, [], 'a reused token is refused and pushes nothing')

  assert.equal(await post('/v1/withdraw', { delegationToken: 'token-2' }), 200)
  await settle()
  assert.deepEqual(hits, ['Bearer hook-token'], 'withdrawal')
})
