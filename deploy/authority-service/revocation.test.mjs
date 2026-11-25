import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const here = path.dirname(new URL(import.meta.url).pathname)
const app = name => ({ type: 'supabase-adult', name, origin: `https://${name}.example.net`, url: 'https://db.example.net', publicKey: 'pk', serviceKey: 'sk' })

test('a revoked app is refused a read credential without a restart', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'revoke-'))
  const partnersFile = path.join(tmp, 'partners.json'), db = path.join(tmp, 'a.sqlite')
  fs.writeFileSync(partnersFile, JSON.stringify({ alpha: app('alpha'), beta: app('beta') }))
  const pds = http.createServer((_, res) => { res.writeHead(500); res.end('{}') }).listen(0, '127.0.0.1')
  await new Promise(resolve => pds.once('listening', resolve))
  const port = await new Promise(resolve => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })
  new DatabaseSync(db).exec('CREATE TABLE IF NOT EXISTS feed_clients (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL)')
  const tokens = {}
  for (const id of ['alpha', 'beta']) {
    const tokenFile = path.join(tmp, `${id}.token`)
    const registered = spawnSync('node', [path.join(here, 'register-client.mjs'), id, db, tokenFile])
    assert.equal(registered.status, 0, String(registered.stderr))
    tokens[id] = fs.readFileSync(tokenFile, 'utf8')
  }
  const server = spawn('node', [path.join(here, 'server.mjs')], { stdio: 'ignore', env: { ...process.env,
    ODP_ADMISSION_PORT: String(port), ODP_PDS_URL: `http://127.0.0.1:${pds.address().port}`, ODP_SPACE_URI: 'at://did:plc:x/space/a/b',
    ODP_SPACE_AUTHORITY_DID: 'did:plc:x', ODP_SPACE_AUTHORITY_PASSWORD: 'p', PDS_ADMIN_PASSWORD: 'p',
    ODP_PARTNERS_FILE: partnersFile, ODP_ADMISSION_DB: db } })
  try {
    for (let i = 0; ; i++) {
      try { await fetch(`http://127.0.0.1:${port}/v1/config`); break } catch { if (i > 80) throw Error('server did not start'); await new Promise(r => setTimeout(r, 100)) }
    }
    // The key is malformed on purpose: 400 means the request passed the app guard, 403/503 means it was refused.
    const status = async id => (await fetch(`http://127.0.0.1:${port}/v1/space/credential`, { method: 'POST',
      headers: { authorization: `Bearer ${tokens[id]}`, 'content-type': 'application/json' }, body: JSON.stringify({ credentialKey: 'x' }) })).status
    assert.equal(await status('alpha'), 400)
    fs.writeFileSync(partnersFile, JSON.stringify({ beta: app('beta') }))
    assert.equal(await status('alpha'), 403)
    assert.equal(await status('beta'), 400)
    fs.writeFileSync(partnersFile, '{not json')
    assert.equal(await status('beta'), 503)
  } finally {
    server.kill()
    pds.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
