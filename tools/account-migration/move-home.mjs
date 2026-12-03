#!/usr/bin/env node
// Moves every account of one home with the same DIDs, by running tools/account-migration for each of them.
// Built for a home that goes from the Spaces alpha to the beta ON THE SAME HOSTNAME: the old home is switched
// off, the new one starts on the same address, and each account is imported from an export taken just before.
// See docs/LIVE-MOVE-TO-BETA.md. Secrets are read from the credential files the plan names, never printed.
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { activate, buildConfig, createAccount, exportAccount, importSpaces, readmitMembers, rollbackIdentity, switchIdentity, verify, xrpcPost } from './lib.mjs'
import { pdsEndpoint, plcDocument, signerFromHex } from './plc.mjs'

const usage = `Move a whole home account by account (same DIDs, same hostname).

Usage: node move-home.mjs <command> --plan plan.json

  preflight   no change: every account is on the source in the identity directory, the key we hold is one of its
              rotation keys, and the source login works
  export      read every account from the source (the source must still be running), keeping the permission to create
              each account on the destination
  import      on the destination: create each account, switch its identity, activate, import its Spaces, verify
  readmit     after every account has moved: admit the members each Space had on the source again (the export kept the lists)
  rollback    put every identity back as it was before import (only after import started; the old home must still hold its data)

plan.json: { "source": URL, "dest": URL, "plcUrl": URL, "exportRoot": DIR, "credentialsDir": DIR,
  "options": { "sourceAlpha": bool, "convertAlphaContent": bool, "acceptStateLoss": bool, "readmitMembers": bool,
               "keepAllowedApps": bool, "serviceAuthTtl": seconds, "allowInsecure": bool },
  "accounts": [ { "name": "michael", "did": "did:plc:...", "spaces": ["at:space/did:plc:.../TYPE/KEY"],
                  "keepRotationKeys": ["did:key:..."], "recoveryKeyType": "k256|p256",
                  "allowEmptySpace": true (only for a Space meant to hold no record) } ] }
Each account has <credentialsDir>/<name>.json: { "sourcePassword": "...", "destPassword": "...", "recoveryKeyHex": "64 hex" }.
The destination's admin password for the one-use invites is read from ODP_MOVE_DEST_ADMIN_PASSWORD.
`

const { values, positionals } = parseArgs({ allowPositionals: true, options: { plan: { type: 'string' }, help: { type: 'boolean' } } })
const command = positionals[0]
if (values.help || !command || !values.plan) { process.stdout.write(usage); process.exit(command && values.plan ? 0 : 2) }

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
