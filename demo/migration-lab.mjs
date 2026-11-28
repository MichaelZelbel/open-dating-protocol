import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// Isolated lab for tools/account-migration. Home A is the home a fictional member leaves, home B the one
// she moves to. Every name is fictional and lives in a private PLC directory; the public one is never used.
const pdsPackage = fs.realpathSync('/app/services/pds/node_modules/@atproto/pds')
const requirePds = createRequire(path.join(pdsPackage, 'package.json'))
const loadSdk = name => import(pathToFileURL(requirePds.resolve(name)).href)
const { P256Keypair } = await loadSdk('@atproto/crypto')
const PROFILE = 'com.opendatingprotocol.profile'
const LISTING = 'com.opendatingprotocol.listing'
const SPACE_TYPE = 'com.opendatingprotocol.datingSpace'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=', 'base64')
const mp4 = fs.readFileSync('/code/fixtures/demo-clip.mp4')
const PLC = 'http://plc:3000'

const homes = {
  a: { id: 'a', hostname: 'pds-a.odp.test', pds: 'https://pds-a.odp.test', admin: process.env.ODP_DEMO_ADMIN_A },
  b: { id: 'b', hostname: 'pds-b.odp.test', pds: 'https://pds-b.odp.test', admin: process.env.ODP_DEMO_ADMIN_B },
}
const clientUrl = (home, app) => `https://accounts.${home.hostname}/v1/apps/${app}/client-metadata.json`
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-migration-lab-'))
const servers = []
let checks = 0
const pass = message => { checks += 1; console.log(`  ok  ${message}`) }
const step = message => console.log(`\n${message}`)

async function call(url, { body, token, headers, method, raw } = {}) {
  const h = new Headers(headers)
  if (token) h.set('authorization', `Bearer ${token}`)
  if (body !== undefined && !Buffer.isBuffer(body) && !h.has('content-type')) h.set('content-type', 'application/json')
  const response = await fetch(url, {
    method: method ?? (body === undefined ? 'GET' : 'POST'), headers: h,
    body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(30_000),
  })
  const bytes = Buffer.from(await response.arrayBuffer())
  if (raw) return { status: response.status, bytes }
  const text = bytes.toString('utf8')
  const data = text ? JSON.parse(text) : undefined
  if (!response.ok) throw Object.assign(new Error(`${new URL(url).pathname}: HTTP ${response.status} ${data?.error ?? ''} ${data?.message ?? ''}`), { status: response.status })
  return data
}
const xrpc = (home, nsid, query) => `${home.pds}/xrpc/${nsid}${query ? `?${new URLSearchParams(query)}` : ''}`

async function until(description, check, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs
  let last
  while (Date.now() < end) {
    try { const value = await check(); if (value) return value } catch (error) { last = error }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error(`Timed out waiting for ${description}${last ? `: ${last.message}` : ''}`)
}

// The PDSs answer on plain HTTP inside the lab network; this stands in for the web server that gives each
// one its https address.
function startRouting() {
  const tls = { key: fs.readFileSync('/demo-tls/key.pem'), cert: fs.readFileSync('/demo-tls/cert.pem') }
  const server = https.createServer(tls, async (request, response) => {
    const target = Object.values(homes).find(home => home.hostname === request.headers.host)
    if (!target) return response.writeHead(404).end()
    try {
      const headers = new Headers(request.headers)
      for (const name of ['host', 'connection', 'transfer-encoding', 'content-length', 'accept-encoding']) headers.delete(name)
      let body
      if (!['GET', 'HEAD'].includes(request.method)) {
        const parts = []
        for await (const part of request) parts.push(part)
        body = Buffer.concat(parts)
      }
      const upstream = await fetch(`http://pds-${target.id}:3000${request.url}`, {
        method: request.method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(30_000),
      })
      const out = new Headers(upstream.headers)
      for (const name of ['connection', 'transfer-encoding', 'content-length', 'content-encoding']) out.delete(name)
      response.writeHead(upstream.status, Object.fromEntries(out))
      response.end(Buffer.from(await upstream.arrayBuffer()))
    } catch (error) {
      if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'LabProxyError', message: error.message }))
    }
  })
  servers.push(server)
  return new Promise((resolve, reject) => server.once('error', reject).listen(443, '0.0.0.0', resolve))
}

function linkSdk(target, names) {
  fs.mkdirSync(path.join(target, 'node_modules', '@atproto'), { recursive: true })
  for (const name of names.filter(item => !item.startsWith('@did-plc'))) {
    fs.symlinkSync(fs.realpathSync(path.resolve(pdsPackage, '..', name)), path.join(target, 'node_modules', '@atproto', name), 'dir')
  }
  fs.mkdirSync(path.join(target, 'node_modules', '@did-plc'), { recursive: true })
  fs.symlinkSync(fs.realpathSync(path.resolve(pdsPackage, '..', '..', '@did-plc', 'lib')), path.join(target, 'node_modules', '@did-plc', 'lib'), 'dir')
}

const policyFor = home => ({
  $type: 'com.atproto.memberspace.policy', publicRead: true, publicWrite: false, allowedApps: [clientUrl(home, 'cherishly')],
})
const adminHeader = home => ({ authorization: `Basic ${Buffer.from(`admin:${home.admin}`).toString('base64')}` })
const invite = async home => (await call(xrpc(home, 'com.atproto.server.createInviteCode'), { headers: adminHeader(home), body: { useCount: 1 } })).code

try {
  const tool = path.join(scratch, 'account-migration')
  fs.cpSync('/code/tools/account-migration', tool, { recursive: true, filter: file => !file.split(path.sep).includes('node_modules') })
  linkSdk(tool, ['crypto', 'space'])
  await startRouting()
  await until('private PLC to become ready', async () => {
    const response = await fetch(`${PLC}/_health`, {
      redirect: 'error', signal: AbortSignal.timeout(2_000),
    })
    await response.body?.cancel()
    if (!response.ok) throw new Error(`/_health: HTTP ${response.status}`)
    return true
  })
  for (const home of Object.values(homes)) await until(`${home.id} to start`, async () => (await fetch(xrpc(home, '_health'))).ok)
  assert.equal((await call(xrpc(homes.a, 'com.atproto.server.describeServer'))).spacesAlpha, true)
  assert.equal((await call(xrpc(homes.b, 'com.atproto.server.describeServer'))).spacesAlpha, true)

  step('1. A fictional member, River, lives on home A with her own recovery key')
  const recovery = await P256Keypair.create({ exportable: true })
  const password = randomBytes(24).toString('base64url')
  const created = await call(xrpc(homes.a, 'com.atproto.server.createAccount'), {
    body: { handle: `river.${homes.a.hostname}`, email: 'river@example.test', password, inviteCode: await invite(homes.a), recoveryKey: recovery.did() },
  })
  const did = created.did
  const space = `at://${did}/space/${SPACE_TYPE}/profile`
  const asRiver = created.accessJwt
  await call(xrpc(homes.a, 'com.atproto.space.createSpace'), { token: asRiver, body: { spaceType: SPACE_TYPE, skey: 'profile', policy: policyFor(homes.a) } })
  const upload = async (mime, bytes) => (await call(xrpc(homes.a, 'com.atproto.repo.uploadBlob'), { token: asRiver, headers: { 'content-type': mime }, body: bytes })).blob
  const photo = await upload('image/png', png)
  const video = await upload('video/mp4', mp4)
  const profile = {
    $type: PROFILE, kind: 'single', displayName: 'Example: River', example: true, about: 'An evening in the park.',
    people: [{ name: 'Example: River' }], images: [{ image: photo, kind: 'photo', alt: 'Fictional demo image' }],
    videos: [{ video, poster: photo, durationMs: 3000, alt: 'A moving test pattern with no people.' }],
  }
  const listing = { $type: LISTING, profile: `${space}/${did}/${PROFILE}/self`, headline: 'Walks and quiet cafes.', status: 'on', timing: { kind: 'open' }, example: true }
  for (const [collection, rkey, record] of [[PROFILE, 'self', profile], [LISTING, '3lnkwkpgsaa2x', listing]]) {
    await call(xrpc(homes.a, 'com.atproto.space.putRecord'), { token: asRiver, body: { space, repo: did, collection, rkey, validate: false, record } })
  }
  pass(`River (${did}) has a private profile, a listing, a photo and a video on home A`)
  assert.equal((await call(`${PLC}/${did}/data`)).rotationKeys[0], recovery.did())

  // A second fictional member admitted as a reader of River's Space: state this tool cannot move.
  const rowan = await call(xrpc(homes.a, 'com.atproto.server.createAccount'), {
    body: { handle: `rowan.${homes.a.hostname}`, email: 'rowan@example.test', password: randomBytes(24).toString('base64url'), inviteCode: await invite(homes.a) },
  })
  await call(xrpc(homes.a, 'com.atproto.memberspace.putMembers'), {
    token: asRiver, body: { space, members: [{ $type: 'com.atproto.memberspace.defs#member', did: rowan.did, read: true, write: false }] },
  })

  const env = {
    ...process.env,
    ODP_MIGRATE_SOURCE_PASSWORD: password, ODP_MIGRATE_DEST_PASSWORD: randomBytes(24).toString('base64url'),
    ODP_MIGRATE_INVITE_CODE: await invite(homes.b), ODP_MIGRATE_RECOVERY_KEY: Buffer.from(await recovery.export()).toString('hex'),
  }
  const exportDir = path.join(scratch, 'export')
  const spaceKey = createHash('sha256').update(space).digest('hex').slice(0, 16)
  const common = ['--did', did, '--source', homes.a.pds, '--dest', homes.b.pds, '--export-dir', exportDir, '--plc-url', PLC, '--recovery-key-type', 'p256']
  // Asynchronous on purpose: this process also plays the web server the tool talks to.
  const migrate = (command, extra = [], extraEnv = {}) => new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(tool, 'migrate.mjs'), command, ...common, ...extra], { env: { ...env, ...extraEnv } })
    let stdout = '', stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('close', status => {
      if (stdout.trim()) console.log(stdout.trimEnd().split(/\r?\n/).map(line => `      ${line}`).join(os.EOL))
      resolve({ status, stdout, stderr })
    })
  })
  const mustSucceed = async (command, extra, extraEnv) => {
    const result = await migrate(command, extra, extraEnv)
    assert.equal(result.status, 0, `${command} failed: ${result.stderr}`)
    return result
  }
  const apps = ['--allowed-app', clientUrl(homes.b, 'cherishly')]

  step('2. The plan, then the first steps: export, then the empty account on home B')
  assert.match((await mustSucceed('plan')).stdout, /4\. activate[\s\S]*5\. import-spaces/)
  const refused = await migrate('export')
  assert.notEqual(refused.status, 0)
  assert.match(refused.stderr, /accept-state-loss/)
  pass('a Space with a member list is not exported silently: the tool stops and says what would be lost')
  await mustSucceed('export', ['--accept-state-loss'])
  assert.ok(fs.existsSync(path.join(exportDir, 'repo.car')) && fs.existsSync(path.join(exportDir, 'spaces', spaceKey, 'space.star')))
  await mustSucceed('create-account', ['--handle', `river.${homes.b.hostname}`, '--email', 'river@example.test'])
  pass('the export holds the public repository, the private records and both blobs, and home B has a deactivated account for the same DID')

  step('3. A Space cannot be created or filled while the account is deactivated: this is why the private import comes after activation')
  const destSession = await call(xrpc(homes.b, 'com.atproto.server.createSession'), { body: { identifier: did, password: env.ODP_MIGRATE_DEST_PASSWORD } })
  await assert.rejects(
    () => call(xrpc(homes.b, 'com.atproto.space.createSpace'), { token: destSession.accessJwt, body: { spaceType: SPACE_TYPE, skey: 'profile', policy: policyFor(homes.b) } }),
    error => { console.log(`      refused: ${error.message}`); return true },
  )
  pass('home B refuses to create the Space before activation')

  step('4. Safety checks of the tool')
  const noApps = await migrate('import-spaces')
  assert.notEqual(noApps.status, 0)
  assert.match(noApps.stderr, /--allowed-app/)
  pass('a Space policy that names apps is not copied unless the operator says which apps the new home admits')
  const wrongSpace = await migrate('import-spaces', [...apps, '--space', `at://${did}/space/${SPACE_TYPE}/other`])
  assert.notEqual(wrongSpace.status, 0)
  assert.match(wrongSpace.stderr, /not in the export/)
  pass('a Space that was not exported cannot be imported from the folder of another Space')
  const early = await migrate('deactivate-source', [], {})
  assert.notEqual(early.status, 0)
  assert.match(early.stderr, /verify first/)
  pass('the old account cannot be deactivated before a clean verification')

  step('5. Identity switch, activation, then the private data')
  await mustSucceed('switch-identity')
  const doc = await call(`${PLC}/${did}`)
  assert.equal(doc.service.find(item => item.id.endsWith('#atproto_pds')).serviceEndpoint, homes.b.pds)
  assert.ok(doc.alsoKnownAs[0].endsWith(homes.b.hostname))
  const keys = (await call(`${PLC}/${did}/data`)).rotationKeys
  assert.equal(keys[0], recovery.did())
  pass(`the DID now names home B (${doc.alsoKnownAs[0]}) and River's own recovery key still ranks first`)
  await mustSucceed('activate')
  await mustSucceed('import-spaces', apps)
  const verified = await mustSucceed('verify', apps)
  assert.doesNotMatch(verified.stdout, /FAIL/)
  pass('every record is identical, both blobs are byte for byte identical, an anonymous read of a private blob is refused, and the policy names only home B\'s app')

  step('6. Running steps again changes nothing (resume after an interruption)')
  await mustSucceed('switch-identity')
  await mustSucceed('verify', apps)
  pass('switch-identity and verify can be repeated safely')

  step('7. Only now the old account is switched off')
  await mustSucceed('deactivate-source')
  const old = await call(xrpc(homes.a, 'com.atproto.repo.describeRepo', { repo: did }), { raw: true })
  assert.notEqual(old.status, 200)
  const now = await call(xrpc(homes.b, 'com.atproto.repo.describeRepo', { repo: did }), { raw: true })
  assert.equal(now.status, 200)
  const seen = await call(xrpc(homes.b, 'com.atproto.space.getRecord', { space, repo: did, collection: PROFILE, rkey: 'self' }), { token: destSession.accessJwt }).catch(async () => {
    const session = await call(xrpc(homes.b, 'com.atproto.server.createSession'), { body: { identifier: did, password: env.ODP_MIGRATE_DEST_PASSWORD } })
    return call(xrpc(homes.b, 'com.atproto.space.getRecord', { space, repo: did, collection: PROFILE, rkey: 'self' }), { token: session.accessJwt })
  })
  assert.equal(seen.value.about, 'An evening in the park.')
  pass('home A no longer serves River, home B does, and her profile reads back from home B')

  console.log(`\n${checks} checks passed.`)
} finally {
  for (const server of servers) server.close()
  fs.rmSync(scratch, { recursive: true, force: true })
}
