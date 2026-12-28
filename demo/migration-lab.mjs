import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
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
const { CLIENT_ATTESTATION_TYP, createSpaceSigHeaders, spaceHostAud } = await loadSdk('@atproto/space')
const PROFILE = 'com.opendatingprotocol.profile'
const LISTING = 'com.opendatingprotocol.listing'
const NOTE = 'com.example.fictionalnote'
const SPACE_TYPE = 'com.opendatingprotocol.datingSpace'
const CHAT = 'com.opendatingprotocol.chat'
const MESSAGE = 'com.opendatingprotocol.chatMessage'
const CHAT_SPACE = 'com.opendatingprotocol.chatSpace'
const INTIMATE = 'com.opendatingprotocol.intimateProfile'
const INTIMATE_SPACE = 'com.opendatingprotocol.intimateSpace'
const DIARY_SPACE = 'com.example.fictionalSpace'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=', 'base64')
const mp4 = fs.readFileSync('/code/fixtures/demo-clip.mp4')
const PLC = 'http://plc:3000'

const homes = {
  a: { id: 'a', hostname: 'pds-a.odp.test', pds: 'https://pds-a.odp.test', admin: process.env.ODP_DEMO_ADMIN_A },
  b: { id: 'b', hostname: 'pds-b.odp.test', pds: 'https://pds-b.odp.test', admin: process.env.ODP_DEMO_ADMIN_B },
  // Runs the Spaces alpha image: only the source of the alpha-to-beta scenario.
  alpha: { id: 'alpha', hostname: 'pds-alpha.odp.test', pds: 'https://pds-alpha.odp.test', admin: process.env.ODP_DEMO_ADMIN_ALPHA },
}
// Two dating apps and a backup home that read Spaces with their own key, as real ones do. A real home serves the
// app addresses on its accounts host; here the web server below answers them on the hosts this lab has. The backup
// home's address lies on a third host: only its key and its name in a policy matter here.
const clientUrl = (home, app) => `https://${home.hostname}/v1/apps/${app}/client-metadata.json`
const BACKUP = `https://${homes.alpha.hostname}/v1/standby/client-metadata.json`
const readers = Object.fromEntries(['cherishly', 'city-walks', 'backup'].map(id => [id, generateKeyPairSync('ec', { namedCurve: 'P-256' })]))
const clientOf = (home, id) => id === 'backup' ? BACKUP : clientUrl(home, id)
function clientMetadata(request) {
  const url = `https://${request.headers.host}${request.url}`
  const id = url === BACKUP ? 'backup' : /^\/v1\/apps\/([a-z-]+)\/client-metadata\.json$/.exec(request.url)?.[1]
  if (!readers[id]) return undefined
  const origin = new URL(url).origin
  return {
    client_id: url, client_name: id, client_uri: origin, redirect_uris: [`${origin}/callback`], grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'], scope: 'atproto', application_type: 'web', token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_signing_alg: 'ES256',
    dpop_bound_access_tokens: true, jwks: { keys: [{ ...readers[id].publicKey.export({ format: 'jwk' }), kid: `${id}-lab`, use: 'sig', alg: 'ES256' }] },
  }
}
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
  if (!response.ok) throw Object.assign(new Error(`${new URL(url).pathname}: HTTP ${response.status} ${data?.error ?? ''} ${data?.message ?? ''}`), { status: response.status, code: data?.error })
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
    const metadata = clientMetadata(request)
    if (metadata) return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(metadata))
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

const policyFor = (home, ids = ['cherishly']) => ({
  $type: 'com.atproto.memberspace.policy', publicRead: true, publicWrite: false, allowedApps: ids.map(id => clientOf(home, id)),
})
/**
 * What an app gets when it asks a home for a Space with its own key, as an app does that no member has signed in to:
 * the number of records it could read, or the name of the home's refusal.
 */
async function readAs(id, home, space) {
  const did = space.slice('at:space/'.length).split('/')[0]
  const now = Math.floor(Date.now() / 1000)
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const client = clientOf(home, id)
  const input = `${encode({ typ: CLIENT_ATTESTATION_TYP, alg: 'ES256', kid: `${id}-lab` })}.${encode({ iss: client, sub: client, aud: spaceHostAud(did), iat: now, exp: now + 60, jti: randomUUID() })}`
  const clientAttestation = `${input}.${sign('sha256', Buffer.from(input), { key: readers[id].privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
  const keypair = await P256Keypair.create()
  let credential
  try {
    ({ credential } = await call(xrpc(home, 'com.atproto.space.authorizeSpaceSync'), { body: { space, credentialKey: keypair.did(), clientAttestation } }))
  } catch (error) { if (!error.code) throw error; return error.code }
  const { headers } = await createSpaceSigHeaders({ authorization: `Atproto-Space-Credential ${credential}`, audience: did, keypair })
  return (await call(xrpc(home, 'com.atproto.space.listRecords', { space, repo: did, limit: '100' }), { headers })).records.length
}
const REFUSED = 'AppNotAuthorized'
// How a home refuses a Space that no app may read: it does not even say that the Space is there.
const HIDDEN = 'SpaceNotFound'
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
  const chats = `at:space/${did}/${CHAT_SPACE}/chats`
  const intimateKey = `intimate-${randomBytes(16).toString('hex')}`
  const intimate = `at:space/${did}/${INTIMATE_SPACE}/${intimateKey}`
  const asRiver = created.accessJwt
  const everyReader = ['cherishly', 'city-walks', 'backup']
  for (const [spaceType, skey, policy] of [
    [SPACE_TYPE, 'profile', policyFor(homes.a, everyReader)], [CHAT_SPACE, 'chats', policyFor(homes.a, ['backup'])],
    [INTIMATE_SPACE, intimateKey, { $type: 'com.atproto.managedspace.policy', managingApp: `did:web:${homes.a.hostname}#odp-intimate` }],
    [DIARY_SPACE, 'diary', { $type: 'com.atproto.personalspace.policy' }],
  ]) await call(xrpc(homes.a, 'com.atproto.space.createSpace'), { token: asRiver, body: { spaceType, skey, policy } })
  const upload = async (mime, bytes) => (await call(xrpc(homes.a, 'com.atproto.repo.uploadBlob'), { token: asRiver, headers: { 'content-type': mime }, body: bytes })).blob
  const photo = await upload('image/png', png)
  const video = await upload('video/mp4', mp4)
  const profile = {
    $type: PROFILE, kind: 'single', displayName: 'Example: River', example: true, about: 'An evening in the park.',
    people: [{ name: 'Example: River' }], images: [{ image: photo, kind: 'photo', alt: 'Fictional demo image' }],
    videos: [{ video, poster: photo, durationMs: 3000, alt: 'A moving test pattern with no people.' }],
  }
  const listing = { $type: LISTING, profile: `${space}/${did}/${PROFILE}/self`, headline: 'Walks and quiet cafes.', status: 'on', timing: { kind: 'open' }, example: true }
  const write = (home, token, inSpace, collection, rkey, record) =>
    call(xrpc(home, 'com.atproto.space.putRecord'), { token, body: { space: inSpace, repo: inSpace.split('/')[1], collection, rkey, validate: false, record } })
  await write(homes.a, asRiver, space, PROFILE, 'self', profile)
  await write(homes.a, asRiver, space, LISTING, '3lnkwkpgsaa2x', listing)
  const chatKey = '3lnkwkpgschat'
  const createdAt = new Date().toISOString()
  const message = (n, text = `Fictional message ${n}.`) => [MESSAGE, `3lnkmsg${String(n).padStart(6, '0')}`,
    { $type: MESSAGE, chat: chatKey, mine: n % 2 === 0, text, createdAt }]
  const chat = { $type: CHAT, createdAt, updatedAt: createdAt, app: 'Cherishly', kind: 'date', mine: randomBytes(32).toString('base64url'), peer: randomBytes(32).toString('base64url') }
  await write(homes.a, asRiver, chats, CHAT, chatKey, chat)
  const MESSAGES = 230
  for (let n = 1; n <= MESSAGES; n += 1) await write(homes.a, asRiver, chats, ...message(n))
  await write(homes.a, asRiver, intimate, INTIMATE, 'self', { $type: INTIMATE, tags: ['example-tag'], tagLabels: [{ id: 'example-tag', label: 'Example tag' }], show: false, visibility: 'matches', appIds: ['cherishly'] })
  // A public record with a picture of its own: the archive of the public repository does not hold the file.
  const avatar = await upload('image/png', Buffer.concat([png, Buffer.from('avatar')]))
  await call(xrpc(homes.a, 'com.atproto.repo.putRecord'), { token: asRiver, body: { repo: did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', displayName: 'Example: River', avatar } } })
  pass(`River (${did}) has a private profile, a listing, a photo and a video on home A, a chat with ${MESSAGES} messages, intimate tags, an empty diary Space and a public picture`)
  assert.deepEqual([await readAs('cherishly', homes.a, space), await readAs('city-walks', homes.a, space), await readAs('backup', homes.a, space)], [2, 2, 2])
  assert.deepEqual([await readAs('cherishly', homes.a, chats), await readAs('city-walks', homes.a, chats), await readAs('backup', homes.a, chats)], [REFUSED, REFUSED, 100])
  pass('at home A both dating apps read her profile and neither reads her chats; her backup home reads both')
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
  const apps = ['cherishly', 'city-walks'].flatMap(id => ['--allowed-app', clientUrl(homes.b, id)])
  const refusal = async (run, command, extra, pattern) => {
    const result = await run(command, extra)
    assert.notEqual(result.status, 0, `${command} went through`)
    assert.match(result.stderr, pattern)
  }

  step('2. What the plan says and what stops the export, before anything has moved')
  await refusal(migrate, 'plan', apps, /com\.example\.fictionalSpace\/diary[\s\S]*--leave-space com\.example\.fictionalSpace\/diary/)
  pass('a Space the tool does not know stops the plan: it is named, and the operator has to move it or leave it')
  const leave = ['--leave-space', `${DIARY_SPACE}/diary`]
  await refusal(migrate, 'plan', leave, /--allowed-app/)
  await refusal(migrate, 'export', [...leave, '--accept-state-loss'], /--allowed-app/)
  pass('a Space policy that names apps is not copied unless the operator says which apps the new home admits')
  await refusal(migrate, 'plan', [...leave, ...apps, '--allowed-app', `chats=${clientUrl(homes.b, 'cherishly')}`], /cannot read the chats at the old home/)
  pass('an app that could not read the chats at the old home cannot be named for them')
  const planned = (await mustSucceed('plan', [...leave, ...apps])).stdout
  assert.match(planned, /4\. activate[\s\S]*5\. import-spaces/)
  assert.ok(planned.includes(`moves: ${chats}: at the new home read by nobody but the account itself`) && planned.includes(`moves: ${intimate}`) && planned.includes(BACKUP))
  await refusal(migrate, 'export', [...leave, ...apps], /accept-state-loss/)
  pass('a Space with a member list is not exported silently: the tool stops and says what would be lost')

  step('2b. The first steps: export, then the empty account on home B')
  await mustSucceed('export', [...leave, ...apps, '--accept-state-loss'])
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
  const wrongSpace = await migrate('import-spaces', [...apps, '--space', `at:space/${did}/${SPACE_TYPE}/other`])
  assert.notEqual(wrongSpace.status, 0)
  assert.match(wrongSpace.stderr, /not in the export/)
  pass('a Space that was not exported cannot be imported from the folder of another Space')
  const early = await migrate('deactivate-source', [], {})
  assert.notEqual(early.status, 0)
  assert.match(early.stderr, /verify first/)
  pass('the old account cannot be deactivated before a clean verification')

  await write(homes.a, asRiver, chats, ...message(301, 'Written after the export.'))
  await refusal(migrate, 'switch-identity', [], /was written to[\s\S]*Run export again/)
  assert.equal((await call(`${PLC}/${did}`)).service.find(item => item.id.endsWith('#atproto_pds')).serviceEndpoint, homes.a.pds)
  await mustSucceed('export', [...leave, ...apps, '--accept-state-loss'])
  await mustSucceed('create-account')
  pass('a message written after the export stops the identity switch; a second export holds it')

  step('5. Identity switch, activation, then the private data')
  const entryBefore = await call(`${PLC}/${did}/data`)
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
  assert.match(verified.stdout, new RegExp(`${MESSAGES + 1} ${MESSAGE} record`))
  pass('every record is identical, both blobs are byte for byte identical, an anonymous read of a private blob is refused, and the policies are the planned ones')
  assert.deepEqual([await readAs('cherishly', homes.b, space), await readAs('city-walks', homes.b, space)], [2, 2])
  for (const id of everyReader) assert.equal(await readAs(id, homes.b, chats), HIDDEN, `${id} and the chats`)
  assert.equal(await readAs('backup', homes.b, space), REFUSED)
  for (const id of everyReader) assert.equal(await readAs(id, homes.b, intimate), HIDDEN, `${id} and the intimate tags`)
  const policyAt = async (home, token, uri) => (await call(xrpc(home, 'com.atproto.space.getSpace', { space: uri }), { token })).policy
  const atB = (await call(xrpc(homes.b, 'com.atproto.server.createSession'), { body: { identifier: did, password: env.ODP_MIGRATE_DEST_PASSWORD } })).accessJwt
  const chatPolicy = await policyAt(homes.b, atB, chats)
  assert.deepEqual([chatPolicy.allowedApps, chatPolicy.publicRead], [[], false])
  assert.equal((await policyAt(homes.b, atB, intimate)).$type, 'com.atproto.personalspace.policy')
  assert.equal((await call(xrpc(homes.b, 'com.atproto.sync.getBlob', { did, cid: avatar.ref.$link }), { raw: true })).status, 200)
  pass('with their own keys, both dating apps read the profile at home B, and neither they nor the old backup home read the chats or the intimate tags; the public picture moved too')

  const contents = async (home, token, uri) => {
    const all = {}
    for (let cursor; ;) {
      const page = await call(xrpc(home, 'com.atproto.space.listRecords', { space: uri, repo: did, limit: '100', ...(cursor ? { cursor } : {}) }), { token })
      for (const record of page.records) all[`${record.collection}/${record.rkey}`] = record.value
      if (!(cursor = page.cursor)) return all
    }
  }
  await write(homes.a, asRiver, chats, ...message(304, 'Written at the old home before she used the new one.'))
  await mustSucceed('export', [...leave, ...apps, '--accept-state-loss'])
  await mustSucceed('import-spaces')
  assert.deepEqual(await contents(homes.b, atB, chats), await contents(homes.a, asRiver, chats))
  assert.equal(await readAs('cherishly', homes.b, chats), HIDDEN)
  pass('while nobody has used her Spaces at home B, a newer export replaces them without a flag')

  step('6. River uses home B, and the whole move runs again (resume after an interruption)')
  await write(homes.b, atB, chats, ...message(302, 'Written at the new home.'))
  await write(homes.b, atB, chats, ...message(5, 'Changed at the new home.'))
  await call(xrpc(homes.b, 'com.atproto.space.deleteRecord'), { token: atB, body: { space: chats, repo: did, collection: MESSAGE, rkey: message(6)[1] } })
  await write(homes.b, atB, space, PROFILE, 'self', { ...profile, about: 'A morning by the river.' })
  const used = [await contents(homes.b, atB, chats), await contents(homes.b, atB, space)]
  const again = await mustSucceed('run', [...leave, ...apps, '--accept-state-loss'])
  assert.doesNotMatch(again.stdout, /FAIL/)
  assert.match(again.stdout, /note .*chats was used at the new home since the import: 2 record\(s\) changed or deleted, 1 new/)
  assert.deepEqual([await contents(homes.b, atB, chats), await contents(homes.b, atB, space)], used)
  pass('nothing she wrote, changed or deleted at home B was undone, and verify tells her changes from a fault of the move')

  step('6b. A message that arrived late at the old home')
  const lateMessage = message(303, 'Written late at the old home.')
  await write(homes.a, asRiver, chats, ...lateMessage)
  await refusal(migrate, 'deactivate-source', [], /never got[\s\S]*chats was written to/)
  await mustSucceed('export', [...leave, ...apps, '--accept-state-loss'])
  await refusal(migrate, 'import-spaces', apps, /was used at the new home[\s\S]*--overwrite-destination chats/)
  assert.deepEqual(await contents(homes.b, atB, chats), used[0])
  await refusal(migrate, 'deactivate-source', [], /./)
  await write(homes.b, atB, chats, ...lateMessage)
  await mustSucceed('verify')
  pass('the old account stays on until home B has that message too, and it is not imported over what she wrote since')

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
  assert.equal(seen.value.about, 'A morning by the river.')
  pass('home A no longer serves River, home B does, and her profile reads back from home B')

  // Her old, switched-off account on home A still holds the chats and the intimate tags as they were.
  const back = runner(['--did', did, '--source', homes.b.pds, '--dest', homes.a.pds, '--export-dir', path.join(scratch, 'export-back'), '--plc-url', PLC, '--recovery-key-type', 'p256'],
    { ...env, ODP_MIGRATE_SOURCE_PASSWORD: env.ODP_MIGRATE_DEST_PASSWORD, ODP_MIGRATE_DEST_PASSWORD: password, ODP_MIGRATE_INVITE_CODE: await invite(homes.a) })
  await succeeding(back)('export', ['--allowed-app', clientUrl(homes.a, 'cherishly')])
  await refusal(back, 'create-account', ['--handle', `river.${homes.a.hostname}`, '--email', 'river@example.test'], /from an earlier time[\s\S]*intimate-/)
  assert.equal((await call(`${PLC}/${did}`)).service.find(item => item.id.endsWith('#atproto_pds')).serviceEndpoint, homes.b.pds)
  pass('she cannot be moved back onto her old account at home A, where the old chats and intimate tags would go live again')

  step('7b. Home B turns out to be the wrong one: the way back')
  await mustSucceed('switch-back')
  assert.deepEqual(await call(`${PLC}/${did}/data`), entryBefore)
  assert.equal((await call(xrpc(homes.a, 'com.atproto.repo.describeRepo', { repo: did }), { raw: true })).status, 200)
  assert.notEqual((await call(xrpc(homes.b, 'com.atproto.repo.describeRepo', { repo: did }), { raw: true })).status, 200)
  const homeAgain = await call(xrpc(homes.a, 'com.atproto.server.createSession'), { body: { identifier: did, password } })
  await call(xrpc(homes.a, 'com.atproto.space.putRecord'), { token: homeAgain.accessJwt, body: {
    space: chats, repo: did, collection: MESSAGE, rkey: 'back-home', validate: false, record: { $type: MESSAGE, chat: 'c1', mine: true, text: 'Back at the old home.' },
  } })
  pass('River\'s identity has exactly the entry it had before the move, home A serves her again although her account there was off, and home B does not')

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
  const skyAlphaChats = `at://${skyDid}/space/${CHAT_SPACE}/chats`
  const skyBetaChats = `at:space/${skyDid}/${CHAT_SPACE}/chats`
  await call(xrpc(homes.alpha, 'com.atproto.space.createSpace'), { token: sky.accessJwt, body: { spaceType: CHAT_SPACE, skey: 'chats', policy: policyFor(homes.alpha, ['backup']) } })
  for (const [collection, rkey, record] of [[CHAT, chatKey, chat], ...[1, 2, 3].map(n => message(n))]) {
    await call(xrpc(homes.alpha, 'com.atproto.space.putRecord'), { token: sky.accessJwt, body: { space: skyAlphaChats, repo: skyDid, collection, rkey, validate: false, record } })
  }
  pass(`Sky (${skyDid}) has a private profile, a listing that points at her profile by its alpha-form address, a photo and a video on the alpha home, and a chat that her backup home reads`)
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
  const skyRun = ['--source-alpha']
  // This time the backup home goes on reading the chats: the operator names it for exactly that Space.
  const skyApps = ['--allowed-app', `profile=${clientUrl(homes.b, 'cherishly')}`, '--allowed-app', `chats=${BACKUP}`]
  await refusal(skyMigrate, 'export', [...skyRun, '--space', skyBetaSpace, ...skyApps.slice(0, 2), '--accept-state-loss'], /chatSpace\/chats[\s\S]*--leave-space chats/)
  pass('from the alpha: naming only the profile Space stops the export, because her chats would stay behind')
  // Pine, admitted as a reader on the alpha, is state the tool cannot move; then the alpha-form address inside the listing.
  const members = await skyMigrate('export', [...skyRun, ...skyApps])
  assert.notEqual(members.status, 0)
  assert.match(members.stderr, /accept-state-loss/)
  const content = await skyMigrate('export', [...skyRun, ...skyApps, '--accept-state-loss'])
  assert.notEqual(content.status, 0)
  assert.match(content.stderr, /alpha address inside their content/)
  assert.match(content.stderr, /--convert-alpha-content/)
  pass('from the alpha: the member list is not exported silently, and a listing that holds an alpha-form address is not exported silently either: the tool stops and names the flag that decides')
  await skyMust('export', [...skyRun, ...skyApps, '--accept-state-loss', '--convert-alpha-content'])
  const skyKey = createHash('sha256').update(skyBetaSpace).digest('hex').slice(0, 16)
  assert.ok(!fs.existsSync(path.join(skyExportDir, 'spaces', skyKey, 'space.star')), 'no alpha archive is kept')
  const exportedListing = JSON.parse(fs.readFileSync(path.join(skyExportDir, 'spaces', skyKey, 'records.json'), 'utf8'))[LISTING][0].value
  assert.equal(exportedListing.profile, `${skyBetaSpace}/${skyDid}/${PROFILE}/self`)
  assert.deepEqual(exportedListing, { ...skyListing, profile: `${skyBetaSpace}/${skyDid}/${PROFILE}/self` })
  pass('with --convert-alpha-content only the address in the listing\'s profile field was rewritten (the headline and every other value are as they were)')
  await skyMust('create-account', [...skyRun, '--handle', `wren.${homes.b.hostname}`, '--email', 'wren@example.test'])
  await skyMust('switch-identity', skyRun)
  await skyMust('activate', skyRun)
  await skyMust('import-spaces', skyRun)
  const skyVerified = await skyMust('verify', skyRun)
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
  assert.deepEqual([await readAs('cherishly', homes.b, skyBetaSpace), await readAs('cherishly', homes.b, skyBetaChats), await readAs('city-walks', homes.b, skyBetaChats), await readAs('backup', homes.b, skyBetaChats)], [3, REFUSED, REFUSED, 4])
  pass('her dating app reads her profile at home B and not her chats; the backup home that was named for the chats reads those')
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
  // A deactivated account (River on home B, after step 7b; her Space still exists there).
  const riverOff = await call(xrpc(homes.b, 'com.atproto.server.createSession'), { body: { identifier: did, password: env.ODP_MIGRATE_DEST_PASSWORD } })
  console.log(`      createSpace: ${await refusedWith(() => call(xrpc(homes.b, 'com.atproto.space.createSpace'), { token: riverOff.accessJwt, body: { spaceType: SPACE_TYPE, skey: 'second', policy: policyFor(homes.b) } }), /AccountDeactivated/)}`)
  console.log(`      putRecord: ${await refusedWith(() => call(xrpc(homes.b, 'com.atproto.space.putRecord'), { token: riverOff.accessJwt, body: { space, repo: did, collection: LISTING, rkey: 'late', validate: false, record: { ...listing, headline: 'late' } } }), /AccountDeactivated/)}`)
  const late = await call(xrpc(homes.b, 'com.atproto.repo.uploadBlob'), { token: riverOff.accessJwt, headers: { 'content-type': 'image/png' }, body: png })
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
