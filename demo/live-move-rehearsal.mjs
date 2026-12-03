import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// Runs inside the lab started by demo/live-move-rehearsal.sh. One mode per call: replay, prepare, import, rollback.
const mode = process.env.LM_MODE
const home = process.env.LM_HOME
const upstream = process.env.LM_UPSTREAM
const work = '/work'
const host = fs.readFileSync(`${work}/hostname`, 'utf8').trim()
const PLC = 'http://plc:3000'
const pdsPackage = fs.realpathSync('/app/node_modules/@atproto/pds')
const requirePds = createRequire(path.join(pdsPackage, 'package.json'))
const loadSdk = name => import(pathToFileURL(requirePds.resolve(name)).href)
const { Secp256k1Keypair, P256Keypair } = await loadSdk('@atproto/crypto')
const say = message => console.log(message)
let checks = 0
const ok = message => { checks += 1; say(`  ok  ${message}`) }
const envFile = file => Object.fromEntries(fs.readFileSync(file, 'utf8').split('\n').filter(line => line.includes('=')).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]))
const pdsEnv = envFile(`${work}/config/pds.env`)
const authorityEnv = envFile(`${work}/config/authority.env`)
const plcFiles = fs.readdirSync(`${work}/plc`).filter(name => /^audit-.*\.json$/.test(name))
const plcDids = plcFiles.map(name => `did:plc:${name.slice(6, -5)}`)

async function until(description, check, timeoutMs = 90_000) {
  const end = Date.now() + timeoutMs
  let last
  while (Date.now() < end) {
    try { const value = await check(); if (value) return value } catch (error) { last = error }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error(`Timed out waiting for ${description}${last ? `: ${last.message}` : ''}`)
}
async function json(url, init) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000), ...init })
  const text = await response.text()
  if (!response.ok) throw Object.assign(new Error(`${new URL(url).pathname}: HTTP ${response.status} ${text.slice(0, 200)}`), { status: response.status })
  if (!text) return undefined
  try { return JSON.parse(text) } catch { return text }
}
const pds = `https://${host}`
const xrpc = (nsid, query) => `${pds}/xrpc/${nsid}${query ? `?${new URLSearchParams(query)}` : ''}`
const login = async (identifier, password) => (await json(xrpc('com.atproto.server.createSession'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier, password }) })).accessJwt
const authed = token => ({ headers: { authorization: `Bearer ${token}` } })

// The hostname answers here, as the home's web server does on the live host: the PDS, and the did:web documents.
function startRouting() {
  const tls = { key: fs.readFileSync('/lab-tls/key.pem'), cert: fs.readFileSync('/lab-tls/cert.pem') }
  const server = https.createServer(tls, async (request, response) => {
    try {
      const name = (request.headers.host ?? '').split(':')[0]
      if (request.url === '/.well-known/did.json' && name !== host) {
        const file = `${work}/examples/did/${name}/did.json`
        if (!fs.existsSync(file)) return response.writeHead(404).end()
        return response.writeHead(200, { 'content-type': 'application/did+ld+json' }).end(fs.readFileSync(file))
      }
      const headers = new Headers(request.headers)
      for (const key of ['host', 'connection', 'transfer-encoding', 'content-length', 'accept-encoding']) headers.delete(key)
      let body
      if (!['GET', 'HEAD'].includes(request.method)) { const parts = []; for await (const part of request) parts.push(part); body = Buffer.concat(parts) }
      const result = await fetch(`http://${upstream}:3000${request.url}`, { method: request.method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(60_000) })
      const out = new Headers(result.headers)
      for (const key of ['connection', 'transfer-encoding', 'content-length', 'content-encoding']) out.delete(key)
      response.writeHead(result.status, Object.fromEntries(out))
      response.end(Buffer.from(await result.arrayBuffer()))
    } catch (error) {
      if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'LabProxyError', message: error.message }))
    }
  })
  return new Promise((resolve, reject) => server.once('error', reject).listen(443, '0.0.0.0', () => resolve(server)))
}

function linkSdk(target, names) {
  fs.mkdirSync(path.join(target, 'node_modules', '@atproto'), { recursive: true })
  for (const name of names) fs.symlinkSync(fs.realpathSync(path.resolve(pdsPackage, '..', name)), path.join(target, 'node_modules', '@atproto', name), 'dir')
  fs.mkdirSync(path.join(target, 'node_modules', '@did-plc'), { recursive: true })
  fs.symlinkSync(fs.realpathSync(path.resolve(pdsPackage, '..', '..', '@did-plc', 'lib')), path.join(target, 'node_modules', '@did-plc', 'lib'), 'dir')
}
function toolCopy() {
  const target = '/tmp/account-migration'
  if (!fs.existsSync(target)) {
    fs.cpSync('/code/tools/account-migration', target, { recursive: true, filter: file => !file.split(path.sep).includes('node_modules') })
    linkSdk(target, ['crypto', 'space'])
  }
  return target
}
// Asynchronous on purpose: the routing proxy runs in this process and must keep answering while the tool runs.
function run(command, args, env = {}) {
  return new Promise(resolve => {
    const child = spawn(command, args, { env: { ...process.env, ...env } })
    let output = ''
    child.stdout.on('data', chunk => { output += chunk })
    child.stderr.on('data', chunk => { output += chunk })
    const timer = setTimeout(() => child.kill(), 600_000)
    child.on('close', code => { clearTimeout(timer); resolve({ code, output }) })
  })
}
const moveHome = async (command, env) => {
  const result = await run('node', [`${toolCopy()}/move-home.mjs`, command, '--plan', `${work}/plan/plan.json`], env)
  say(result.output.trimEnd().split('\n').map(line => `    | ${line}`).join('\n'))
  return result
}

// ---------------------------------------------------------------------------------------------------------------
if (mode === 'replay') {
  say('Rebuilding the real DIDs in the private PLC from their public operation logs')
  await until('the private PLC', async () => (await fetch(`${PLC}/_health`)).ok)
  for (const [index, file] of plcFiles.entries()) {
    const did = plcDids[index]
    const log = JSON.parse(fs.readFileSync(`${work}/plc/${file}`, 'utf8')).filter(entry => !entry.nullified)
    for (const entry of log.sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      await json(`${PLC}/${did}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(entry.operation) })
    }
    const last = await json(`${PLC}/${did}/log/audit`)
    assert.equal(last.length, log.length)
    assert.equal(last.at(-1).cid, log.at(-1).cid, `${did}: the replayed log ends in the same operation`)
    ok(`${did} replayed: ${log.length} operation(s), same final operation as the public log`)
  }
} else if (mode === 'prepare') {
  const server = await startRouting()
  await until('the alpha home', async () => (await fetch(xrpc('_health'))).ok)
  say(`The alpha home answers at ${pds}: ${JSON.stringify(await json(xrpc('_health')))}`)
  const repos = (await json(xrpc('com.atproto.sync.listRepos', { limit: '100' }))).repos
  const managed = fs.existsSync(`${work}/secrets/managed-secrets.json`) ? JSON.parse(fs.readFileSync(`${work}/secrets/managed-secrets.json`, 'utf8')) : {}
  const extra = fs.existsSync(`${work}/secrets/extra-secrets.json`) ? JSON.parse(fs.readFileSync(`${work}/secrets/extra-secrets.json`, 'utf8')) : {}
  const homeKey = await Secp256k1Keypair.import(Buffer.from(pdsEnv.PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX, 'hex'))
  const spaceConfig = JSON.parse(fs.readFileSync(`${work}/config/space.json`, 'utf8'))
  fs.mkdirSync(`${work}/plan/credentials`, { recursive: true, mode: 0o700 })
  const accounts = []
  const notMoved = []
  const before = {}
  for (const repo of repos) {
    if (!repo.did.startsWith('did:plc:')) { say(`${repo.did}: a did:web example account (moved by deploy/authority-service/examples.mjs, see below)`); continue }
    const data = await json(`${PLC}/${repo.did}/data`)
    before[repo.did] = data
    if (!repo.active) { say(`${repo.did}: deactivated on this home (${repo.status}); it is not moved`); notMoved.push({ did: repo.did, why: `deactivated here (${repo.status})` }); continue }
    const handle = data.alsoKnownAs[0].replace('at://', '')
    let name, password, recoveryKeyHex, recoveryKeyType, note = ''
    if (repo.did === spaceConfig.authorityDid) {
      name = 'authority'; password = authorityEnv.ODP_SPACE_AUTHORITY_PASSWORD; recoveryKeyType = 'k256'
      recoveryKeyHex = authorityEnv.ODP_SPACE_AUTHORITY_RECOVERY_KEY ?? extra.bAuthorityRecoveryKey
    } else if (managed[repo.did]) {
      name = handle.split('.')[0]; password = managed[repo.did].password; recoveryKeyHex = managed[repo.did].recoveryKeyHex; recoveryKeyType = 'p256'
    } else {
      // An account whose own recovery key nobody holds. Its password is reset on the LAB copy only, and the move is signed
      // with the old home's own rotation key, which is the only key of this identity that we hold.
      name = handle.split('.')[0]; recoveryKeyHex = pdsEnv.PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX; recoveryKeyType = 'k256'
      password = randomBytes(24).toString('base64url'); note = ' (signed with the old home key; password reset on the lab copy)'
      await json(xrpc('com.atproto.admin.updateAccountPassword'), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`admin:${pdsEnv.PDS_ADMIN_PASSWORD}`).toString('base64')}` }, body: JSON.stringify({ did: repo.did, password }) })
    }
    assert.ok(recoveryKeyHex, `no recovery key for ${repo.did}`)
    const signer = await (recoveryKeyType === 'p256' ? P256Keypair : Secp256k1Keypair).import(Buffer.from(recoveryKeyHex, 'hex'))
    const keep = data.rotationKeys.filter(key => key !== signer.did() && key !== homeKey.did())
    // The Spaces this account owns, as the home itself lists them.
    const token = await login(repo.did, password)
    let spaces = []
    try {
      const listed = await json(xrpc('com.atproto.space.listSpaces', { repo: repo.did, limit: '100' }), authed(token))
      spaces = (listed.spaces ?? []).map(item => (typeof item === 'string' ? item : item.uri ?? item.space)).filter(Boolean)
      say(`${name}: listSpaces answered ${JSON.stringify(listed).slice(0, 300)}`)
    } catch (error) { say(`${name}: listSpaces failed (${error.message})`) }
    spaces = spaces.map(uri => uri.replace(/^at:\/\/([^/]+)\/space\/(.+)$/, 'at:space/$1/$2')).filter(uri => uri.startsWith(`at:space/${repo.did}/`))
    if (!spaces.length) spaces = [`at:space/${repo.did}/com.opendatingprotocol.datingSpace/${repo.did === spaceConfig.authorityDid ? 'main' : 'profile'}`]
    fs.writeFileSync(`${work}/plan/credentials/${name}.json`, JSON.stringify({ sourcePassword: password, destPassword: password, recoveryKeyHex }), { mode: 0o600 })
    accounts.push({ name, did: repo.did, handle, spaces, keepRotationKeys: keep, recoveryKeyType, allowEmptySpace: repo.did === spaceConfig.authorityDid || name.startsWith('c-') })
    say(`${name} (${repo.did}): ${spaces.length} Space(s), rotation keys ${data.rotationKeys.length}, signing with key ...${signer.did().slice(-8)}, keeping ${keep.length}${note}`)
  }
  fs.writeFileSync(`${work}/plan/before-plc.json`, JSON.stringify(before))
  fs.writeFileSync(`${work}/plan/plan.json`, JSON.stringify({
    source: pds, dest: pds, plcUrl: PLC, exportRoot: `${work}/exports`, credentialsDir: `${work}/plan/credentials`,
    options: { sourceAlpha: true, convertAlphaContent: true, acceptStateLoss: true, readmitMembers: false, keepAllowedApps: true, serviceAuthTtl: 3000 },
    accounts,
  }, null, 1), { mode: 0o600 })
  fs.writeFileSync(`${work}/plan/not-moved.json`, JSON.stringify(notMoved))
  assert.equal((await moveHome('preflight')).code, 0, 'preflight failed')
  ok('preflight: every account has a key we hold and a working login')
  assert.equal((await moveHome('export')).code, 0, 'export failed')
  ok('export: every account read from the alpha, with the permission to create it on the beta saved')
  server.close()
} else if (mode === 'import') {
  const server = await startRouting()
  await until('the beta home', async () => (await fetch(xrpc('_health'))).ok)
  say(`The beta home answers at ${pds}: ${JSON.stringify(await json(xrpc('_health')))}`)
  const plan = JSON.parse(fs.readFileSync(`${work}/plan/plan.json`, 'utf8'))
  const before = JSON.parse(fs.readFileSync(`${work}/plan/before-plc.json`, 'utf8'))
  const adminEnv = { ODP_MOVE_DEST_ADMIN_PASSWORD: pdsEnv.PDS_ADMIN_PASSWORD }
  assert.equal((await moveHome('import', adminEnv)).code, 0, 'import failed')
  ok('import: every account created, switched, activated, filled and verified on the beta')
  assert.equal((await moveHome('readmit')).code, 0, 'readmit failed')
  ok('the members of each Space admitted again')

  // What each account looks like on the beta, from outside.
  for (const account of plan.accounts) {
    const data = await json(`${PLC}/${account.did}/data`)
    assert.equal(data.services.atproto_pds.endpoint, pds)
    assert.notEqual(data.verificationMethods.atproto, before[account.did].verificationMethods.atproto, 'a new signing key')
    assert.deepEqual(data.alsoKnownAs, before[account.did].alsoKnownAs, 'same handle')
    const exportedRecords = JSON.parse(fs.readFileSync(`${path.join(work, 'exports', account.name, 'spaces')}/${fs.readdirSync(path.join(work, 'exports', account.name, 'spaces'))[0]}/records.json`, 'utf8'))
    ok(`${account.name}: same DID and handle, new signing key, rotation keys now ${data.rotationKeys.map(key => `...${key.slice(-8)}`).join(', ')}; ${Object.values(exportedRecords).flat().length} record(s) in its first Space`)
  }
  const member = plan.accounts.find(account => account.name !== 'authority' && fs.existsSync(`${work}/exports/${account.name}`))
  // The profile, listing and picture of the first real member, read back as the member, with the beta-form addresses.
  for (const account of plan.accounts.filter(item => item.name !== 'authority')) {
    const credentials = JSON.parse(fs.readFileSync(`${work}/plan/credentials/${account.name}.json`, 'utf8'))
    const token = await login(account.did, credentials.destPassword)
    const spaceUri = account.spaces.find(uri => uri.endsWith('/profile')) ?? account.spaces[0]
    const records = (await json(xrpc('com.atproto.space.listRecords', { space: spaceUri, repo: account.did, limit: '100' }), authed(token))).records
    say(`${account.name}: ${records.length} record(s) in ${spaceUri}: ${records.map(record => `${record.collection.split('.').pop()}/${record.rkey}`).join(', ')}`)
    for (const record of records) assert.doesNotMatch(JSON.stringify(record.value), /at:\/\/did:[a-z]+:[^/\s"]+\/space\//, 'no alpha-form address left in a record')
    const listing = records.find(record => record.collection.endsWith('.listing'))
    if (listing?.value.profile) assert.match(listing.value.profile, /^at:space\//, 'the listing points at its profile in the beta form')
    const blobs = (await json(xrpc('com.atproto.space.listBlobs', { space: spaceUri, repo: account.did, limit: '100' }), authed(token))).cids
    for (const cid of blobs) {
      const bytes = Buffer.from(await (await fetch(xrpc('com.atproto.space.getBlob', { space: spaceUri, repo: account.did, cid }), authed(token))).arrayBuffer())
      assert.ok(bytes.length > 0)
      const exportedBlob = fs.readFileSync(`${work}/exports/${account.name}/spaces/${fs.readdirSync(`${work}/exports/${account.name}/spaces`).find(dir => fs.existsSync(`${work}/exports/${account.name}/spaces/${dir}/blobs/${cid}`))}/blobs/${cid}`)
      assert.ok(bytes.equals(exportedBlob), 'a blob is byte for byte what the alpha held')
    }
    ok(`${account.name}: ${records.length} record(s) and ${blobs.length} blob(s) read back in the beta form`)
  }

  // The authority's Space and who may read it.
  const authority = plan.accounts.find(account => account.name === 'authority')
  const credentials = JSON.parse(fs.readFileSync(`${work}/plan/credentials/authority.json`, 'utf8'))
  const mainSpace = authority.spaces.find(uri => uri.endsWith('/main'))
  const authorityToken = await login(authority.did, credentials.destPassword)
  const members = (await json(xrpc('com.atproto.memberspace.listMembers', { space: mainSpace, limit: '100' }), authed(authorityToken))).members
  const exportedMembersFile = `${work}/exports/authority/spaces/${fs.readdirSync(`${work}/exports/authority/spaces`)[0]}/members.json`
  const wanted = JSON.parse(fs.readFileSync(exportedMembersFile, 'utf8'))
  say(`the authority's Space ${mainSpace}: ${wanted.length} member(s) on the alpha, ${members.length} on the beta`)
  assert.deepEqual(members.map(item => item.did).sort(), wanted.map(item => item.did).sort())
  ok('the dating Space has exactly the members it had on the alpha')

  // The authority service's own setup step, as install-authority.sh runs it, on the moved authority.
  if (fs.existsSync(`${work}/config/space.json`)) {
    const space = JSON.parse(fs.readFileSync(`${work}/config/space.json`, 'utf8'))
    say(`space.json before: ${space.spaceUri}`)
  }
  // The did:web examples (home A only): published documents reset to their first state, accounts created again on the beta.
  if (fs.existsSync(`${work}/examples/state.json`)) {
    const statePath = `${work}/examples/state.json`
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
    const oldKeys = state.accounts.map(item => item.finalDoc?.verificationMethod?.find(method => method.id.endsWith('#atproto'))?.publicKeyMultibase)
    if (!fs.existsSync('/tmp/authority-service')) {
      fs.cpSync('/code/deploy/authority-service', '/tmp/authority-service', { recursive: true, filter: file => !file.split(path.sep).includes('node_modules') })
      linkSdk('/tmp/authority-service', ['crypto', 'space'])
    }
    const examples = await import('/tmp/authority-service/examples.mjs')
    const configDir = '/tmp/ex-config'
    fs.mkdirSync(configDir, { recursive: true })
    for (const name of ['pds.env', 'authority.env', 'admission.env']) fs.copyFileSync(`${work}/config/${name}`, `${configDir}/${name}`)
    const betaSpace = JSON.parse(fs.readFileSync(`${work}/config/space.json`, 'utf8'))
    betaSpace.spaceUri = betaSpace.spaceUri.replace(/^at:\/\/([^/]+)\/space\/(.+)$/, 'at:space/$1/$2')
    fs.writeFileSync(`${configDir}/space.json`, JSON.stringify(betaSpace))
    fs.mkdirSync('/tmp/ex-data', { recursive: true })
    fs.rmSync('/tmp/ex-data/pds', { recursive: true, force: true })
    fs.symlinkSync(`${work}/beta-data`, '/tmp/ex-data/pds')
    fs.rmSync('/tmp/ex-data/examples', { recursive: true, force: true })
    fs.symlinkSync(`${work}/examples`, '/tmp/ex-data/examples')
    const home = examples.loadHome({ configDir, dataDir: '/tmp/ex-data', fixtureDir: '/code/fixtures/' })
    home.localPds = `http://${upstream}:3000`
    // The step docs/LIVE-MOVE-TO-BETA.md gives: keep the ten identities, rewrite their saved state for the beta.
    examples.rebaseState(home)
    ok('examples.mjs rebase: the saved state of the ten identities rewritten for the beta Space and fixture pack')
    home.docRetry = { attempts: 3, wait: 500 }
    const result = await examples.load(home, { client: examples.createClient(home.localPds) })
    ok(`the ten did:web examples are live on the beta: ${result.created.length} accounts created, ${result.admitted.length} admitted, ${result.written} records written, ${result.blobs} blobs read back`)
    const after = JSON.parse(fs.readFileSync(statePath, 'utf8'))
    const newKeys = after.accounts.map(item => item.finalDoc?.verificationMethod?.find(method => method.id.endsWith('#atproto'))?.publicKeyMultibase)
    assert.ok(newKeys.every((key, index) => key && key !== oldKeys[index]), 'every example now publishes the beta signing key')
    ok('every example document now publishes its beta signing key')
    for (const item of after.accounts) {
      const profile = await json(xrpc('com.atproto.repo.describeRepo', { repo: item.did }))
      assert.equal(profile.did, item.did)
    }
    ok('the examples answer on the beta by their did:web identity')
  }
  say(`\n${checks} checks passed in this phase.`)
  server.close()
} else if (mode === 'rollback') {
  const server = await startRouting()
  const plan = JSON.parse(fs.readFileSync(`${work}/plan/plan.json`, 'utf8'))
  const before = JSON.parse(fs.readFileSync(`${work}/plan/before-plc.json`, 'utf8'))
  assert.equal((await moveHome('rollback')).code, 0, 'rollback failed')
  for (const account of plan.accounts) {
    const data = await json(`${PLC}/${account.did}/data`)
    assert.deepEqual(data, before[account.did], `${account.did} says again what it said before the move`)
  }
  ok('rollback: every identity says again exactly what it said before the move')
  server.close()
} else if (mode === 'alpha-again') {
  // After the rollback the alpha runs again on its untouched data directory: every account logs in and reads what it held.
  const server = await startRouting()
  await until('the alpha home', async () => (await fetch(xrpc('_health'))).ok)
  const plan = JSON.parse(fs.readFileSync(`${work}/plan/plan.json`, 'utf8'))
  for (const account of plan.accounts) {
    const credentials = JSON.parse(fs.readFileSync(`${work}/plan/credentials/${account.name}.json`, 'utf8'))
    const token = await login(account.did, credentials.sourcePassword)
    for (const uri of account.spaces) {
      const alphaUri = uri.replace(/^at:space\/([^/]+)\/(.+)$/, 'at://$1/space/$2')
      const exportedDir = fs.readdirSync(`${work}/exports/${account.name}/spaces`)[0]
      const records = JSON.parse(fs.readFileSync(`${work}/exports/${account.name}/spaces/${exportedDir}/records.json`, 'utf8'))
      const count = Object.values(records).flat().length
      const listed = (await json(xrpc('com.atproto.space.listRecords', { space: alphaUri, repo: account.did, limit: '100' }), authed(token))).records
      assert.equal(listed.length, count, `${account.name}: the alpha still holds its ${count} record(s)`)
    }
    ok(`${account.name}: logs in on the alpha again and finds its Space as it was`)
  }
  server.close()
} else throw new Error(`Unknown LM_MODE ${mode}`)
