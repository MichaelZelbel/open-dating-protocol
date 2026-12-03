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
const pdsPackage = fs.realpathSync('/app/node_modules/@atproto/pds')
const requirePds = createRequire(path.join(pdsPackage, 'package.json'))
const loadSdk = name => import(pathToFileURL(requirePds.resolve(name)).href)
const { P256Keypair } = await loadSdk('@atproto/crypto')
const PROFILE = 'com.opendatingprotocol.profile'
const LISTING = 'com.opendatingprotocol.listing'
const NOTE = 'com.example.fictionalnote'
const SPACE_TYPE = 'com.opendatingprotocol.datingSpace'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=', 'base64')
const mp4 = fs.readFileSync('/code/fixtures/demo-clip.mp4')
const PLC = 'http://plc:3000'

const homes = {
  a: { id: 'a', hostname: 'pds-a.odp.test', pds: 'https://pds-a.odp.test', admin: process.env.ODP_DEMO_ADMIN_A },
  b: { id: 'b', hostname: 'pds-b.odp.test', pds: 'https://pds-b.odp.test', admin: process.env.ODP_DEMO_ADMIN_B },
  // Runs the Spaces alpha image: only the source of the alpha-to-beta scenario.
  alpha: { id: 'alpha', hostname: 'pds-alpha.odp.test', pds: 'https://pds-alpha.odp.test', admin: process.env.ODP_DEMO_ADMIN_ALPHA },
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
  // The identity directory starts after its database and can still be starting when the homes are up; a signup
  // that reaches it first fails with "Unable to perform PLC operation" (issue #75).
  await until('the identity directory to answer', async () => (await fetch(`${PLC}/_health`)).ok)
  for (const home of Object.values(homes)) await until(`${home.id} to start`, async () => (await fetch(xrpc(home, '_health'))).ok)
  // The beta PDS does not advertise Spaces in describeServer; its Spaces methods answer a bad call by name.
  for (const home of [homes.a, homes.b]) {
    const spaces = await fetch(xrpc(home, 'com.atproto.space.getRepo'))
    assert.equal(spaces.status, 400)
    assert.match(await spaces.text(), /Invalid com\.atproto\.space\.getRepo params/)
  }

  step('1. A fictional member, River, lives on home A with her own recovery key')
  const recovery = await P256Keypair.create({ exportable: true })
  const password = randomBytes(24).toString('base64url')
  const created = await call(xrpc(homes.a, 'com.atproto.server.createAccount'), {
    body: { handle: `river.${homes.a.hostname}`, email: 'river@example.test', password, inviteCode: await invite(homes.a), recoveryKey: recovery.did() },
  })
  const did = created.did
  const space = `at:space/${did}/${SPACE_TYPE}/profile`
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
  const runner = (args, baseEnv) => (command, extra = [], extraEnv = {}) => new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(tool, 'migrate.mjs'), command, ...args, ...extra], { env: { ...baseEnv, ...extraEnv } })
    let stdout = '', stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('close', status => {
      if (stdout.trim()) console.log(stdout.trimEnd().split(/\r?\n/).map(line => `      ${line}`).join(os.EOL))
      resolve({ status, stdout, stderr })
    })
  })
  const succeeding = run => async (command, extra, extraEnv) => {
    const result = await run(command, extra, extraEnv)
    assert.equal(result.status, 0, `${command} failed: ${result.stderr}`)
    return result
  }
  const migrate = runner(common, env)
  const mustSucceed = succeeding(migrate)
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
  const wrongSpace = await migrate('import-spaces', [...apps, '--space', `at:space/${did}/${SPACE_TYPE}/other`])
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

  step('8. Alpha to beta: Sky leaves a home that still runs the Spaces alpha')
  assert.equal((await call(xrpc(homes.alpha, 'com.atproto.server.describeServer'))).spacesAlpha, true)
  pass('home "alpha" runs the Spaces alpha image (describeServer says spacesAlpha), homes A and B run the beta')
  const skyRecovery = await P256Keypair.create({ exportable: true })
  const skyPassword = randomBytes(24).toString('base64url')
  const sky = await call(xrpc(homes.alpha, 'com.atproto.server.createAccount'), {
    body: { handle: `wren.${homes.alpha.hostname}`, email: 'sky@example.test', password: skyPassword, inviteCode: await invite(homes.alpha), recoveryKey: skyRecovery.did() },
  })
  const skyDid = sky.did
  // The alpha writes a Space address with the word space after the authority; the beta puts it first.
  const skyAlphaSpace = `at://${skyDid}/space/${SPACE_TYPE}/profile`
  const skyBetaSpace = `at:space/${skyDid}/${SPACE_TYPE}/profile`
  await call(xrpc(homes.alpha, 'com.atproto.space.createSpace'), { token: sky.accessJwt, body: { spaceType: SPACE_TYPE, skey: 'profile', policy: policyFor(homes.alpha) } })
  const skyUpload = async (mime, bytes) => (await call(xrpc(homes.alpha, 'com.atproto.repo.uploadBlob'), { token: sky.accessJwt, headers: { 'content-type': mime }, body: bytes })).blob
  const skyPhoto = await skyUpload('image/png', png)
  const skyVideo = await skyUpload('video/mp4', mp4)
  const skyProfile = {
    $type: PROFILE, kind: 'single', displayName: 'Example: Sky', example: true, about: 'Coffee before sunrise.',
    people: [{ name: 'Example: Sky' }], images: [{ image: skyPhoto, kind: 'photo', alt: 'Fictional demo image' }],
    videos: [{ video: skyVideo, poster: skyPhoto, durationMs: 3000, alt: 'A moving test pattern with no people.' }],
  }
  // A record in a collection the tool is not told about: it must move too.
  const skyNote = { $type: NOTE, text: 'A fictional note in a collection nobody named.' }
  const skyListing = { $type: LISTING, profile: `${skyAlphaSpace}/${skyDid}/${PROFILE}/self`, headline: 'Sunrise walks.', status: 'on', timing: { kind: 'open' }, example: true }
  for (const [collection, rkey, record] of [[PROFILE, 'self', skyProfile], [LISTING, '3lnkwkpgsbb2x', skyListing], [NOTE, 'n1', skyNote]]) {
    await call(xrpc(homes.alpha, 'com.atproto.space.putRecord'), { token: sky.accessJwt, body: { space: skyAlphaSpace, repo: skyDid, collection, rkey, validate: false, record } })
  }
  pass(`Sky (${skyDid}) has a private profile, a listing that points at her profile by its alpha-form address, a photo and a video on the alpha home`)
  const skyEnv = {
    ...process.env,
    ODP_MIGRATE_SOURCE_PASSWORD: skyPassword, ODP_MIGRATE_DEST_PASSWORD: randomBytes(24).toString('base64url'),
    ODP_MIGRATE_INVITE_CODE: await invite(homes.b), ODP_MIGRATE_RECOVERY_KEY: Buffer.from(await skyRecovery.export()).toString('hex'),
  }
  const skyExportDir = path.join(scratch, 'export-sky')
  const skyCommon = ['--did', skyDid, '--source', homes.alpha.pds, '--dest', homes.b.pds, '--export-dir', skyExportDir, '--plc-url', PLC, '--recovery-key-type', 'p256']
  const skyMigrate = runner(skyCommon, skyEnv)
  const skyMust = succeeding(skyMigrate)
  const pine = await call(xrpc(homes.alpha, 'com.atproto.server.createAccount'), {
    body: { handle: `pine.${homes.alpha.hostname}`, email: 'pine@example.test', password: randomBytes(24).toString('base64url'), inviteCode: await invite(homes.alpha) },
  })
  await call(xrpc(homes.alpha, 'com.atproto.memberspace.putMembers'), {
    token: sky.accessJwt, body: { space: skyAlphaSpace, members: [{ $type: 'com.atproto.memberspace.defs#member', did: pine.did, read: true, write: false }] },
  })
  const skyRun = ['--source-alpha', '--space', skyBetaSpace]
  const skyApps = ['--allowed-app', clientUrl(homes.b, 'cherishly')]
  // Pine, admitted as a reader on the alpha, is state the tool cannot move; then the alpha-form address inside the listing.
  const members = await skyMigrate('export', skyRun)
  assert.notEqual(members.status, 0)
  assert.match(members.stderr, /accept-state-loss/)
  const content = await skyMigrate('export', [...skyRun, '--accept-state-loss'])
  assert.notEqual(content.status, 0)
  assert.match(content.stderr, /alpha address inside their content/)
  assert.match(content.stderr, /--convert-alpha-content/)
  pass('from the alpha: the member list is not exported silently, and a listing that holds an alpha-form address is not exported silently either: the tool stops and names the flag that decides')
  await skyMust('export', [...skyRun, '--accept-state-loss', '--convert-alpha-content'])
  const skyKey = createHash('sha256').update(skyBetaSpace).digest('hex').slice(0, 16)
  assert.ok(!fs.existsSync(path.join(skyExportDir, 'spaces', skyKey, 'space.star')), 'no alpha archive is kept')
  const exportedListing = JSON.parse(fs.readFileSync(path.join(skyExportDir, 'spaces', skyKey, 'records.json'), 'utf8'))[LISTING][0].value
  assert.equal(exportedListing.profile, `${skyBetaSpace}/${skyDid}/${PROFILE}/self`)
  assert.deepEqual(exportedListing, { ...skyListing, profile: `${skyBetaSpace}/${skyDid}/${PROFILE}/self` })
  pass('with --convert-alpha-content only the address in the listing\'s profile field was rewritten (the headline and every other value are as they were)')
  await skyMust('create-account', [...skyRun, '--handle', `wren.${homes.b.hostname}`, '--email', 'wren@example.test'])
  await skyMust('switch-identity', skyRun)
  await skyMust('activate', skyRun)
  await skyMust('import-spaces', [...skyRun, ...skyApps])
  const skyVerified = await skyMust('verify', [...skyRun, ...skyApps])
  assert.doesNotMatch(skyVerified.stdout, /FAIL/)
  pass('alpha to beta: identity, public repository, private records one by one, photo and video moved, and verify found every record, blob and the policy identical to the export')

  step('9. What Sky\'s new home on the beta shows')
  const skyDoc = await call(`${PLC}/${skyDid}`)
  assert.equal(skyDoc.service.find(item => item.id.endsWith('#atproto_pds')).serviceEndpoint, homes.b.pds)
  assert.equal((await call(`${PLC}/${skyDid}/data`)).rotationKeys[0], skyRecovery.did())
  const skySession = (await call(xrpc(homes.b, 'com.atproto.server.createSession'), { body: { identifier: skyDid, password: skyEnv.ODP_MIGRATE_DEST_PASSWORD } })).accessJwt
  const skyRead = (collection, rkey) => call(xrpc(homes.b, 'com.atproto.space.getRecord', { space: skyBetaSpace, repo: skyDid, collection, rkey }), { token: skySession })
  assert.equal((await skyRead(PROFILE, 'self')).value.about, 'Coffee before sunrise.')
  const movedListing = await skyRead(LISTING, '3lnkwkpgsbb2x')
  assert.equal(movedListing.value.profile, `${skyBetaSpace}/${skyDid}/${PROFILE}/self`)
  assert.equal((await skyRead(PROFILE, 'self')).value.videos[0].video.ref.$link, skyVideo.ref.$link)
  const listed = await call(xrpc(homes.b, 'com.atproto.space.listRecords', { space: skyBetaSpace, repo: skyDid, collection: LISTING }), { token: skySession })
  assert.equal(listed.records.length, 1)
  assert.deepEqual((await skyRead(NOTE, 'n1')).value, skyNote)
  const info = await call(xrpc(homes.b, 'com.atproto.space.getSpace', { space: skyBetaSpace }), { token: skySession })
  console.log(`      Space at the destination: ${skyBetaSpace}`)
  console.log(`      listing's profile field:  ${movedListing.value.profile}`)
  assert.deepEqual(info.policy.allowedApps, [clientUrl(homes.b, 'cherishly')])
  pass('the DID names home B with Sky\'s own key first, her records read back from home B in the beta form (the listing\'s profile field too, and a record in a collection nobody named), and only home B\'s app is admitted')
  await assert.rejects(() => call(xrpc(homes.b, 'com.atproto.space.getRecord', { space: skyBetaSpace, repo: skyDid, collection: PROFILE, rkey: 'self' })), error => { console.log(`      anonymous read refused: ${error.message}`); return true })
  pass(`an anonymous read of Sky's private Space on home B is refused (the member list of the alpha home was not carried over, as the tool said it would not)`)
  await skyMust('deactivate-source', skyRun)
  assert.notEqual((await call(xrpc(homes.alpha, 'com.atproto.repo.describeRepo', { repo: skyDid }), { raw: true })).status, 200)
  pass('only after the clean verification is the alpha account switched off')

  step('10. Beta behaviours the standby takeover was written around (docs/STANDBY-HOME.md, open points 2 and 5)')
  const refusedWith = async (fn, pattern) => {
    let message
    try { await fn() } catch (error) { message = error.message }
    assert.match(message ?? 'it was accepted', pattern)
    return message
  }
  // A deactivated account (River on home A, after step 7; her Space still exists there).
  const riverOld = await call(xrpc(homes.a, 'com.atproto.server.createSession'), { body: { identifier: did, password } })
  console.log(`      createSpace: ${await refusedWith(() => call(xrpc(homes.a, 'com.atproto.space.createSpace'), { token: riverOld.accessJwt, body: { spaceType: SPACE_TYPE, skey: 'second', policy: policyFor(homes.a) } }), /AccountDeactivated/)}`)
  console.log(`      putRecord: ${await refusedWith(() => call(xrpc(homes.a, 'com.atproto.space.putRecord'), { token: riverOld.accessJwt, body: { space, repo: did, collection: LISTING, rkey: 'late', validate: false, record: { ...listing, headline: 'late' } } }), /AccountDeactivated/)}`)
  const late = await call(xrpc(homes.a, 'com.atproto.repo.uploadBlob'), { token: riverOld.accessJwt, headers: { 'content-type': 'image/png' }, body: png })
  assert.equal(late.blob.mimeType, 'image/png')
  pass('a deactivated account still cannot create a Space or write a record, but (new on the beta) it can upload a blob')
  // A blob that no record references, on an active account (Sky, home B).
  const loose = Buffer.concat([png, Buffer.from('unreferenced')])
  const looseBlob = (await call(xrpc(homes.b, 'com.atproto.repo.uploadBlob'), { token: skySession, headers: { 'content-type': 'image/png' }, body: loose })).blob
  const readLoose = () => call(xrpc(homes.b, 'com.atproto.space.getBlob', { space: skyBetaSpace, repo: skyDid, cid: looseBlob.ref.$link }), { token: skySession, raw: true })
  const listedBlobs = async () => (await call(xrpc(homes.b, 'com.atproto.space.listBlobs', { space: skyBetaSpace, repo: skyDid }), { token: skySession })).cids
  assert(!(await listedBlobs()).includes(looseBlob.ref.$link))
  await new Promise(resolve => setTimeout(resolve, 20_000))
  assert(!(await listedBlobs()).includes(looseBlob.ref.$link))
  assert.notEqual((await readLoose()).status, 200)
  pass('a blob that no record of the Space references is neither listed in the Space nor readable through it (checked right away and 20 seconds later); the takeover therefore still uploads each blob right before its record')
  const everything = await call(xrpc(homes.b, 'com.atproto.space.listRecords', { space: skyBetaSpace, repo: skyDid }), { token: skySession })
  assert.deepEqual([...new Set(everything.records.map(record => record.collection))].sort(), [LISTING, NOTE, PROFILE].sort())
  pass('listRecords without a collection returns the records of every collection of the Space (the takeover and the alpha export rely on it)')
  // Validation of a record whose type the PDS has no definition for.
  const odpRecord = { $type: PROFILE, kind: 'single', displayName: 'Example: Wren', example: true, people: [{ name: 'Example: Wren' }] }
  const put = (rkey, validate) => call(xrpc(homes.b, 'com.atproto.space.putRecord'), { token: skySession, body: { space: skyBetaSpace, repo: skyDid, collection: PROFILE, rkey, ...(validate === undefined ? {} : { validate }), record: odpRecord } })
  assert.equal((await put('v-omitted')).validationStatus, 'unknown')
  assert.equal((await put('v-false', false)).validationStatus, undefined)
  console.log(`      validate: true: ${await refusedWith(() => put('v-true', true), /Unknown lexicon type/)}`)
  console.log(`      a known type is checked: ${await refusedWith(() => call(xrpc(homes.b, 'com.atproto.space.putRecord'), { token: skySession, body: { space: skyBetaSpace, repo: skyDid, collection: 'app.bsky.feed.post', rkey: 'p1', record: { $type: 'app.bsky.feed.post', createdAt: new Date().toISOString() } } }), /Invalid record key/)}`)
  pass('a third-party record type is accepted when validate is left out (stored as "unknown") or false, and refused with validate: true; the PDS validates types it knows, so clients no longer need validate:false but may keep it')

  console.log(`\n${checks} checks passed.`)
} finally {
  for (const server of servers) server.close()
  fs.rmSync(scratch, { recursive: true, force: true })
}
