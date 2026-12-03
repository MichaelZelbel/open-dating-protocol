#!/usr/bin/env node
// Moves every account of one home with the same DIDs, by running tools/account-migration for each of them.
// Built for a home that goes from the Spaces alpha to the beta ON THE SAME HOSTNAME: the old home is switched
// off, the new one starts on the same address, and each account is imported from an export taken just before.
// See docs/LIVE-MOVE-TO-BETA.md. Secrets are read from the credential files the plan names, never printed.
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { parseArgs } from 'node:util'
import { activate, buildConfig, createAccount, exportAccount, importSpaces, readmitMembers, rollbackIdentity, switchIdentity, verify, xrpcGet, xrpcPost } from './lib.mjs'
import { pdsEndpoint, plcDocument, signerFromHex } from './plc.mjs'

const usage = `Move a whole home account by account (same DIDs, same hostname).

Usage: node move-home.mjs <command> --plan plan.json

  prepare     write plan.json and the credential files for this home from its own configuration, the managed credentials
              and the authority's recovery key (see below); lists every account it leaves out and why
  preflight   no change: every account is on the source in the identity directory, the key we hold is one of its
              rotation keys, and the source login works
  export      read every account from the source (the source must still be running), keeping the permission to create
              each account on the destination
  import      on the destination: create each account, switch its identity, activate, import its Spaces, verify
  readmit     after every account has moved: admit the members each Space had on the source again (the export kept the lists)
  rollback    put every identity back as it was before import (only after import started; the old home must still hold its data)

prepare --home-url https://pds.example --plc-url https://plc.directory --config-dir /etc/open-dating-protocol
        --managed managed.json --export-root DIR --out DIR [--authority-recovery-key-file FILE] [--allow-empty NAME]...
        [--sign-unmanaged-with-home-key]
  reads the accounts the home lists (did:plc only; a deactivated one and the did:web examples are left out), takes each
  password and recovery key from the files named (managed.json: {did: {password, recoveryKeyHex}} for Cherishly-held
  accounts; the authority's from authority.env, or from --authority-recovery-key-file), finds each account's Spaces with
  the home's listSpaces, and keeps every rotation key of the identity except the signing key and the old home's own.
  An account nobody holds a recovery key for is NOT planned unless --sign-unmanaged-with-home-key is given.

plan.json: { "source": URL, "dest": URL, "plcUrl": URL, "exportRoot": DIR, "credentialsDir": DIR,
  "options": { "sourceAlpha": bool, "convertAlphaContent": bool, "acceptStateLoss": bool, "readmitMembers": bool,
               "keepAllowedApps": bool, "serviceAuthTtl": seconds, "allowInsecure": bool },
  "accounts": [ { "name": "michael", "did": "did:plc:...", "spaces": ["at:space/did:plc:.../TYPE/KEY"],
                  "keepRotationKeys": ["did:key:..."], "recoveryKeyType": "k256|p256",
                  "allowEmptySpace": true (only for a Space meant to hold no record) } ] }
Each account has <credentialsDir>/<name>.json: { "sourcePassword": "...", "destPassword": "...", "recoveryKeyHex": "64 hex" }.
The destination's admin password for the one-use invites is read from ODP_MOVE_DEST_ADMIN_PASSWORD.
`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    plan: { type: 'string' }, help: { type: 'boolean' }, 'home-url': { type: 'string' }, 'plc-url': { type: 'string' },
    'config-dir': { type: 'string' }, managed: { type: 'string' }, 'authority-recovery-key-file': { type: 'string' },
    out: { type: 'string' }, 'export-root': { type: 'string' }, 'allow-empty': { type: 'string', multiple: true },
    'sign-unmanaged-with-home-key': { type: 'boolean' },
  },
})
const command = positionals[0]
if (values.help || !command || (command !== 'prepare' && !values.plan)) { process.stdout.write(usage); process.exit(command && (values.plan || command === 'prepare') ? 0 : 2) }

if (command === 'prepare') { await prepare(); process.exit(0) }
const plan = JSON.parse(fs.readFileSync(values.plan, 'utf8'))
const options = plan.options ?? {}
const log = name => message => console.log(`[${name}] ${message}`)

function accountConfig(account, invite) {
  const credentials = JSON.parse(fs.readFileSync(path.join(plan.credentialsDir, `${account.name}.json`), 'utf8'))
  return buildConfig({
    did: account.did, source: plan.source, dest: plan.dest, plcUrl: plan.plcUrl, exportDir: path.join(plan.exportRoot, account.name),
    space: account.spaces, keepRotationKey: account.keepRotationKeys ?? [], recoveryKeyType: account.recoveryKeyType ?? 'k256',
    allowInsecure: options.allowInsecure, sourceAlpha: options.sourceAlpha, convertAlphaContent: options.convertAlphaContent,
    acceptAlphaContent: options.acceptAlphaContent, acceptStateLoss: options.acceptStateLoss, readmitMembers: options.readmitMembers,
    keepAllowedApps: options.keepAllowedApps, allowEmptySpace: account.allowEmptySpace, serviceAuthTtl: options.serviceAuthTtl, log: log(account.name),
  }, {
    ODP_MIGRATE_SOURCE_PASSWORD: credentials.sourcePassword, ODP_MIGRATE_DEST_PASSWORD: credentials.destPassword,
    ODP_MIGRATE_RECOVERY_KEY: credentials.recoveryKeyHex, ODP_MIGRATE_INVITE_CODE: invite,
  })
}

async function invite() {
  const admin = process.env.ODP_MOVE_DEST_ADMIN_PASSWORD
  if (!admin) throw new Error('Missing ODP_MOVE_DEST_ADMIN_PASSWORD')
  const basic = `Basic ${Buffer.from(`admin:${admin}`).toString('base64')}`
  const created = await xrpcPost(plan.dest, 'com.atproto.server.createInviteCode', { useCount: 1 }, { headers: { authorization: basic } })
  return created.code
}

async function preflight(account) {
  const config = accountConfig(account)
  const problems = []
  const say = (ok, message) => { console.log(`[${account.name}] ${ok ? 'ok  ' : 'FAIL'} ${message}`); if (!ok) problems.push(message) }
  const document = await plcDocument(config.plcUrl, config.did)
  say(new URL(pdsEndpoint(document)).origin === config.source, `the identity points at ${config.source}`)
  const signer = await signerFromHex(config.recoveryKeyHex, config.recoveryKeyType)
  const raw = await (await fetch(`${config.plcUrl}/${config.did}/data`)).json()
  say(raw.rotationKeys.includes(signer.did()), `the key we hold (...${signer.did().slice(-8)}) is rotation key ${raw.rotationKeys.indexOf(signer.did()) + 1} of ${raw.rotationKeys.length}`)
  for (const key of account.keepRotationKeys ?? []) say(raw.rotationKeys.includes(key), `the key to keep (...${key.slice(-8)}) is in the identity`)
  const login = await xrpcPost(config.source, 'com.atproto.server.createSession', { identifier: config.sourceIdentifier, password: config.sourcePassword }).then(() => true, () => false)
  say(login, 'the login works on the source')
  say(options.serviceAuthTtl === undefined || options.serviceAuthTtl <= 3600, 'the saved permission lasts at most an hour')
  const target = await fetch(`${config.dest}/xrpc/_health`).then(response => response.ok, () => false)
  say(true, `the destination ${target ? 'answers' : 'does not answer yet (expected before it starts)'}`)
  return problems
}

async function prepare() {
  const need = (value, name) => { if (!value) { console.error(`Missing --${name}`); process.exit(2) } return value }
  const home = need(values['home-url'], 'home-url').replace(/\/$/, '')
  const plcUrl = (values['plc-url'] ?? 'https://plc.directory').replace(/\/$/, '')
  const configDir = need(values['config-dir'], 'config-dir')
  const out = path.resolve(need(values.out, 'out'))
  const exportRoot = path.resolve(need(values['export-root'], 'export-root'))
  const envFile = file => Object.fromEntries(fs.readFileSync(file, 'utf8').split('\n').filter(line => line.includes('=')).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).replace(/^['"]|['"]$/g, '')]))
  const pdsEnv = envFile(path.join(configDir, 'pds.env'))
  const authorityEnv = envFile(path.join(configDir, 'authority.env'))
  const spaceConfig = JSON.parse(fs.readFileSync(path.join(configDir, 'space.json'), 'utf8'))
  const managed = values.managed ? JSON.parse(fs.readFileSync(values.managed, 'utf8')) : {}
  let authorityKey = authorityEnv.ODP_SPACE_AUTHORITY_RECOVERY_KEY
  if (!authorityKey && values['authority-recovery-key-file']) {
    const text = fs.readFileSync(values['authority-recovery-key-file'], 'utf8').trim()
    authorityKey = text.startsWith('{') ? JSON.parse(text).privateKeyHex : text
  }
  const { Secp256k1Keypair, P256Keypair } = await import('@atproto/crypto')
  const importKey = async (type, hex) => (type === 'p256' ? P256Keypair : Secp256k1Keypair).import(Buffer.from(hex, 'hex'))
  const homeKey = (await importKey('k256', pdsEnv.PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX)).did()
  const repos = (await (await fetch(`${home}/xrpc/com.atproto.sync.listRepos?limit=100`)).json()).repos
  fs.mkdirSync(path.join(out, 'credentials'), { recursive: true, mode: 0o700 })
  const accounts = []
  const left = []
  const before = {}
  for (const repo of repos) {
    const say = message => console.log(`${repo.did}: ${message}`)
    if (!repo.did.startsWith('did:plc:')) { left.push(repo.did); say('not planned here (a did:web account: moved by examples.mjs, see docs/LIVE-MOVE-TO-BETA.md)'); continue }
    const data = await (await fetch(`${plcUrl}/${repo.did}/data`)).json()
    before[repo.did] = data
    if (!repo.active) { left.push(repo.did); say(`not planned: deactivated on this home (${repo.status})`); continue }
    const handle = data.alsoKnownAs[0].replace('at://', '')
    const name = repo.did === spaceConfig.authorityDid ? 'authority' : handle.split('.')[0]
    let password, key, type
    if (repo.did === spaceConfig.authorityDid) {
      password = authorityEnv.ODP_SPACE_AUTHORITY_PASSWORD; key = authorityKey; type = 'k256'
    } else if (managed[repo.did]) {
      ;({ password, recoveryKeyHex: key } = managed[repo.did]); type = 'p256'
    } else if (values['sign-unmanaged-with-home-key']) {
      // Nobody holds this identity's own recovery key. The home's own rotation key is the only key of it we hold; its password is unknown, so it is reset on the home.
      type = 'k256'; key = pdsEnv.PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX; password = randomBytes(24).toString('base64url')
      await xrpcPost(home, 'com.atproto.admin.updateAccountPassword', { did: repo.did, password }, { headers: { authorization: `Basic ${Buffer.from(`admin:${pdsEnv.PDS_ADMIN_PASSWORD}`).toString('base64')}` } })
      say('its password was reset on the home (the move is signed with the old home key)')
    }
    if (!password || !key) { left.push(repo.did); say('NOT PLANNED: no password or recovery key is held for it'); continue }
    const signer = await importKey(type, key)
    if (!data.rotationKeys.includes(signer.did()) ) { left.push(repo.did); say(`NOT PLANNED: the key we hold (...${signer.did().slice(-8)}) is not a rotation key of it`); continue }
    const token = (await xrpcPost(home, 'com.atproto.server.createSession', { identifier: repo.did, password })).accessJwt
    const listed = await xrpcGet(home, 'com.atproto.space.listSpaces', { repo: repo.did, limit: '100' }, { token })
    const spaces = (listed.spaces ?? []).map(item => item.space).filter(uri => typeof uri === 'string').map(uri => uri.replace(/^at:\/\/([^/]+)\/space\/(.+)$/, 'at:space/$1/$2'))
    if (!spaces.length) { left.push(repo.did); say('NOT PLANNED: the home lists no Space for it'); continue }
    const keep = data.rotationKeys.filter(item => item !== signer.did() && item !== homeKey)
    fs.writeFileSync(path.join(out, 'credentials', `${name}.json`), JSON.stringify({ sourcePassword: password, destPassword: password, recoveryKeyHex: key }), { mode: 0o600 })
    accounts.push({ name, did: repo.did, spaces, keepRotationKeys: keep, recoveryKeyType: type, allowEmptySpace: repo.did === spaceConfig.authorityDid || (values['allow-empty'] ?? []).includes(name) })
    say(`planned as "${name}": ${spaces.length} Space(s), signed with key ...${signer.did().slice(-8)}, ${keep.length} other rotation key(s) kept`)
  }
  fs.writeFileSync(path.join(out, 'plc-before.json'), JSON.stringify(before), { mode: 0o600 })
  fs.writeFileSync(path.join(out, 'plan.json'), JSON.stringify({
    source: home, dest: home, plcUrl, exportRoot, credentialsDir: path.join(out, 'credentials'),
    options: { sourceAlpha: true, convertAlphaContent: true, acceptStateLoss: true, readmitMembers: false, keepAllowedApps: true, serviceAuthTtl: 3000 },
    accounts,
  }, null, 1), { mode: 0o600 })
  console.log(`\nplan written to ${path.join(out, 'plan.json')}: ${accounts.length} account(s) planned, ${left.length} left out.`)
}

let failed = 0
for (const account of plan.accounts) {
  try {
    if (command === 'preflight') failed += (await preflight(account)).length
    else if (command === 'export') await exportAccount(accountConfig(account))
    else if (command === 'import') {
      const config = accountConfig(account, await invite())
      await createAccount(config)
      await switchIdentity(config)
      await activate(config)
      await importSpaces(config)
      failed += (await verify(config)).length
    } else if (command === 'readmit') await readmitMembers(accountConfig(account))
    else if (command === 'rollback') {
      const config = accountConfig(account)
      // An account whose identity was never switched has nothing to put back.
      if (!fs.existsSync(path.join(config.exportDir, 'plc-before.json'))) log(account.name)('identity never switched; nothing to roll back')
      else await rollbackIdentity(config)
    }
    else throw new Error(`Unknown command: ${command}`)
  } catch (error) {
    failed += 1
    console.error(`[${account.name}] FAILED: ${error.message}`)
    if (command === 'import') break // never carry on past a failed account: the first one that fails is looked at first
  }
}
console.log(failed ? `\n${failed} problem(s).` : `\n${command}: all ${plan.accounts.length} account(s) passed.`)
process.exit(failed ? 1 : 0)
