import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { profileAppRegistry } from '../deploy/authority-service/profile-directory.mjs'
import { cutover } from './migration-cutover.mjs'
import { assertAdmissionDenied, call, invite, registerRiver, xrpc } from './migration-startup.mjs'

// Isolated lab for tools/account-migration. Home A is the home a fictional member leaves, home B the one
// she moves to. Every name is fictional and lives in a private PLC directory; the public one is never used.
const pdsPackage = fs.realpathSync('/app/services/pds/node_modules/@atproto/pds')
const requirePds = createRequire(path.join(pdsPackage, 'package.json'))
const loadSdk = name => import(pathToFileURL(requirePds.resolve(name)).href)
const { P256Keypair } = await loadSdk('@atproto/crypto')
const { SpaceRef } = await loadSdk('@atproto/syntax')
const { jsonToLex } = await loadSdk('@atproto/lex-json')
const {
  createClientAttestation, createSpaceSigHeaders, encapsulate, formatMacRequest, RECORD_MAC_PROFILE, spaceHostAud, verifyRecord,
} = await loadSdk('@atproto/space')
const PROFILE = 'com.opendatingprotocol.profile'
const LISTING = 'com.opendatingprotocol.listing'
const SPACE_TYPE = 'com.opendatingprotocol.datingSpace'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=', 'base64')
const mp4 = fs.readFileSync('/code/fixtures/demo-clip.mp4')
const PLC = process.env.PDS_DID_PLC_URL
assert.ok(PLC, 'PDS_DID_PLC_URL is required by the migration lab')

const homes = {
  a: { id: 'a', hostname: 'pds-a.odp.test', pds: 'https://pds-a.odp.test', admin: process.env.ODP_DEMO_ADMIN_A },
  b: { id: 'b', hostname: 'pds-b.odp.test', pds: 'https://pds-b.odp.test', admin: process.env.ODP_DEMO_ADMIN_B },
}
const appKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const kid = 'migration-lab'
const clientMetadata = Object.fromEntries(Object.values(homes).map(home => {
  const registry = profileAppRegistry({
    cherishly: { name: 'Cherishly lab fixture', origin: home.pds, profilePublicJwk: { ...appKeys.publicKey.export({ format: 'jwk' }), kid } },
  }, `https://accounts.${home.hostname}`)
  return [home.id, registry.metadata('cherishly')]
}))
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-migration-lab-'))
const servers = []
let checks = 0
const pass = message => { checks += 1; console.log(`  ok  ${message}`) }
const step = message => console.log(`\n${message}`)

// The PDSs answer on plain HTTP inside the lab network; this stands in for the web server that gives each
// one its https address.
function startRouting() {
  const tls = { key: fs.readFileSync('/demo-tls/key.pem'), cert: fs.readFileSync('/demo-tls/cert.pem') }
  const server = https.createServer(tls, async (request, response) => {
    const target = Object.values(homes).find(home => home.hostname === request.headers.host || `accounts.${home.hostname}` === request.headers.host)
    if (!target) return response.writeHead(404).end()
    const metadata = clientMetadata[target.id]
    if (request.method === 'GET' && request.url === new URL(metadata.client_id).pathname) {
      return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(metadata))
    }
    if (request.headers.host !== target.hostname) return response.writeHead(404).end()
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

const policyFor = (home, publicRead) => ({
  $type: 'com.atproto.memberspace.policy', publicRead, publicWrite: false, allowedApps: [clientMetadata[home.id].client_id],
})

const spaceCreation = (ref, home, publicRead) => ({
  spaceType: ref.spaceType, skey: ref.skey, policy: policyFor(home, publicRead),
})

const appSigner = {
  jwtAlg: 'ES256',
  sign: bytes => sign('sha256', bytes, { key: appKeys.privateKey, dsaEncoding: 'ieee-p1363' }),
}

try {
  const tool = path.join(scratch, 'account-migration')
  fs.cpSync('/code/tools/account-migration', tool, { recursive: true, filter: file => !file.split(path.sep).includes('node_modules') })
  linkSdk(tool, ['crypto', 'space'])
  await startRouting()
  const recovery = await P256Keypair.create({ exportable: true })
  const password = randomBytes(24).toString('base64url')
  const created = await registerRiver(homes, PLC, { password, recoveryKey: recovery.did() })
  const did = created.did
  const appSpace = new SpaceRef(did, SPACE_TYPE, 'profile')
  const memberSpace = new SpaceRef(did, SPACE_TYPE, 'member-profile')
  const asRiver = created.accessJwt
  const upload = async (mime, bytes) => (await call(xrpc(homes.a, 'com.atproto.repo.uploadBlob'), { token: asRiver, headers: { 'content-type': mime }, body: bytes })).blob
  const seedSpace = async (ref, publicRead) => {
    const space = ref.toString()
    await call(xrpc(homes.a, 'com.atproto.space.createSpace'), { token: asRiver, body: spaceCreation(ref, homes.a, publicRead) })
    const photo = await upload('image/png', png)
    const video = await upload('video/mp4', mp4)
    const profile = {
      $type: PROFILE, kind: 'single', displayName: 'Example: River', example: true, about: 'An evening in the park.',
      people: [{ name: 'Example: River' }], images: [{ image: photo, kind: 'photo', alt: 'Fictional demo image' }],
      videos: [{ video, poster: photo, durationMs: 3000, alt: 'A moving test pattern with no people.' }],
    }
    const listing = { $type: LISTING, profile: ref.recordUri(did, PROFILE, 'self').toString(), headline: 'Walks and quiet cafes.', status: 'on', timing: { kind: 'open' }, example: true }
    const records = [[PROFILE, 'self', profile], [LISTING, '3lnkwkpgsaa2x', listing]]
    for (const [collection, rkey, record] of records) {
      await call(xrpc(homes.a, 'com.atproto.space.putRecord'), { token: asRiver, body: { space, repo: did, collection, rkey, validate: false, record } })
    }
    return { records, blobs: [[photo.ref.$link, png], [video.ref.$link, mp4]] }
  }
  await seedSpace(appSpace, true)
  const { records, blobs } = await seedSpace(memberSpace, false)
  const space = memberSpace.toString()
  pass(`River (${did}) has a private profile, a listing, a photo and a video on home A`)
  assert.equal((await call(`${PLC}/${did}/data`)).rotationKeys[0], recovery.did())

  // A second fictional member admitted as a reader of River's Space: state this tool cannot move.
  const rowan = await call(xrpc(homes.b, 'com.atproto.server.createAccount'), {
    body: { handle: `rowan.${homes.b.hostname}`, email: 'rowan@example.test', password: randomBytes(24).toString('base64url'), inviteCode: await invite(homes.b) },
  })
  const admitRowan = (home, token, ref) => call(xrpc(home, 'com.atproto.memberspace.putMembers'), {
    token, body: { space: ref.toString(), members: [{ $type: 'com.atproto.memberspace.defs#member', did: rowan.did, read: true, write: false }] },
  })
  await admitRowan(homes.a, asRiver, appSpace)
  await admitRowan(homes.a, asRiver, memberSpace)

  const env = {
    ...process.env,
    ODP_MIGRATE_SOURCE_PASSWORD: password, ODP_MIGRATE_DEST_PASSWORD: randomBytes(24).toString('base64url'),
    ODP_MIGRATE_INVITE_CODE: await invite(homes.b), ODP_MIGRATE_RECOVERY_KEY: Buffer.from(await recovery.export()).toString('hex'),
  }
  const exportDir = path.join(scratch, 'export')
  const spaces = [appSpace, memberSpace].flatMap(ref => ['--space', ref.toString()])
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
  const appOverride = ['--allowed-app', clientMetadata.b.client_id]
  const apps = [...appOverride, ...spaces]

  step('2. The plan, then the first steps: export, then the empty account on home B')
  assert.match((await mustSucceed('plan', spaces)).stdout, /4\. activate[\s\S]*5\. import-spaces/)
  const refused = await migrate('export', spaces)
  assert.notEqual(refused.status, 0)
  assert.match(refused.stderr, /accept-state-loss/)
  pass('a Space with a member list is not exported silently: the tool stops and says what would be lost')
  await mustSucceed('export', [...spaces, '--accept-state-loss'])
  assert.ok(fs.existsSync(path.join(exportDir, 'repo.car')))
  for (const ref of [appSpace, memberSpace]) {
    const key = createHash('sha256').update(ref.toString()).digest('hex').slice(0, 16)
    assert.ok(fs.existsSync(path.join(exportDir, 'spaces', key, 'space.star')))
  }
  await mustSucceed('create-account', ['--handle', `river.${homes.b.hostname}`, '--email', 'river@example.test'])
  pass('the export holds the public repository, the private records and both blobs, and home B has a deactivated account for the same DID')

  step('3. A Space cannot be created or filled while the account is deactivated: this is why the private import comes after activation')
  const destSession = await call(xrpc(homes.b, 'com.atproto.server.createSession'), { body: { identifier: did, password: env.ODP_MIGRATE_DEST_PASSWORD } })
  await assert.rejects(
    () => call(xrpc(homes.b, 'com.atproto.space.createSpace'), { token: destSession.accessJwt, body: spaceCreation(appSpace, homes.b, true) }),
    error => { console.log(`      refused: ${error.message}`); return true },
  )
  pass('home B refuses to create the Space before activation')

  step('4. Safety checks of the tool')
  const noApps = await migrate('import-spaces')
  assert.notEqual(noApps.status, 0)
  assert.match(noApps.stderr, /--allowed-app/)
  pass('a Space policy that names apps is not copied unless the operator says which apps the new home admits')
  const wrongSpace = await migrate('import-spaces', [...appOverride, '--space', new SpaceRef(did, SPACE_TYPE, 'other').toString()])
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

  const owner = await call(xrpc(homes.b, 'com.atproto.server.createSession'), {
    body: { identifier: did, password: env.ODP_MIGRATE_DEST_PASSWORD },
  })
  const readerKey = await P256Keypair.create()
  const rowanAuthorization = async () => {
    const delegation = await call(xrpc(homes.b, 'com.atproto.space.getDelegationToken', { space }), { token: rowan.accessJwt })
    return {
      space, credentialKey: readerKey.did(), delegationToken: delegation.token,
      clientAttestation: await createClientAttestation({
        clientId: clientMetadata.b.client_id, aud: spaceHostAud(did), kid, keypair: appSigner,
      }),
    }
  }
  await assertAdmissionDenied(homes.b, await rowanAuthorization())
  await admitRowan(homes.b, owner.accessJwt, memberSpace)
  const grant = await call(xrpc(homes.b, 'com.atproto.space.authorizeSpaceSync'), { body: await rowanAuthorization() })
  const readerHeaders = async () => (await createSpaceSigHeaders({
    authorization: `Atproto-Space-Credential ${grant.credential}`, audience: did, keypair: readerKey,
  })).headers
  const kem = doc.verificationMethod.find(item => item.id.endsWith('#atproto_kem'))
  assert.ok(kem?.publicKeyMultibase, 'River’s destination DID document must publish a KEM key')
  await cutover({
    home: homes.b, did, space, records, blobs, readerHeaders,
    recordProof: async (collection, rkey) => {
      const mac = await encapsulate(`did:key:${kem.publicKeyMultibase}`)
      return {
        acceptSignature: formatMacRequest(RECORD_MAC_PROFILE, mac.keyShare),
        verify: (data, headers) => verifyRecord({ ...data, value: jsonToLex(data.value) }, {
          ...mac, headers, uri: memberSpace.recordUri(did, collection, rkey).toString(),
        }),
      }
    },
    report: () => pass('Rowan can read River’s unchanged profile, listing, PNG and MP4 after readmission on home B'),
    deactivateSource: async () => {
      step('7. Only now the old account is switched off')
      await mustSucceed('deactivate-source')
    },
  })
  const old = await call(xrpc(homes.a, 'com.atproto.repo.describeRepo', { repo: did }), { raw: true })
  assert.notEqual(old.status, 200)
  const now = await call(xrpc(homes.b, 'com.atproto.repo.describeRepo', { repo: did }), { raw: true })
  assert.equal(now.status, 200)
  const readProfile = token => call(xrpc(homes.b, 'com.atproto.space.getRecord', {
    space: appSpace.toString(), repo: did, collection: PROFILE, rkey: 'self',
  }), { token })
  const seen = await readProfile(destSession.accessJwt).catch(async () => {
    const session = await call(xrpc(homes.b, 'com.atproto.server.createSession'), {
      body: { identifier: did, password: env.ODP_MIGRATE_DEST_PASSWORD },
    })
    return readProfile(session.accessJwt)
  })
  assert.equal(seen.value.about, 'An evening in the park.')
  pass('home A no longer serves River, home B does, and her profile reads back from home B')

  console.log(`\n${checks} checks passed.`)
} finally {
  for (const server of servers) server.close()
  fs.rmSync(scratch, { recursive: true, force: true })
}
