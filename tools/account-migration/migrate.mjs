#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { buildConfig, deactivateSource, plan, runAll, STEP_FUNCTIONS, verify } from './lib.mjs'

const usage = `Move an Open Dating Protocol account, with the same DID, to another Spaces home.

Usage: node migrate.mjs <command> [options]

Before export or run, capture each memberspace roster (DIDs and read/write flags)
as owner. For personal and managed Spaces, confirm policy-specific access instead.
Before switching identity, confirm the destination access plan, including an
allowlisted app and a member for any admitted-member check. --allowed-app none
cannot support that check. Repeated --allowed-app flags apply to every selected
Space. Plan separate export, import and verify groups before switching identity
if Spaces need different app lists. See docs/ACCOUNT-MIGRATION.md.

Commands
  plan              print what will happen, change nothing
  run               export, create-account, switch-identity, activate, import-spaces, verify (never deactivates the source)
  export | create-account | switch-identity | activate | import-spaces | verify
                    one step; each can be repeated
  deactivate-source switch the old account off after a clean owner verify
                    For memberspace, first restore the member DIDs and permissions.
                    For admitted-member access, obtain a fresh credential through a destination-allowlisted app, and verify the
                    destination profile, listing and media as an admitted member.

Options
  --did DID                  the account (did:plc:...)
  --source URL               the home it leaves
  --dest URL                 the home it moves to
  --export-dir DIR           where the export goes. It holds the account's private data: keep it outside any git
                             checkout on an encrypted drive. Delete it and the state file after cutover and final checks.
  --handle HANDLE            the handle on the destination (create-account)
  --email ADDRESS            the account's email (create-account)
  --plc-url URL              identity directory, default https://plc.directory. Test runs MUST pass a private one
  --space AT-URI             a Space to move (repeat). Default: the dating Space "profile"
  --collection NSID          a record collection to verify (repeat). Default: profile and listing
  --allowed-app URL|none     the apps the destination Space admits (repeat). Needed when the Space policy names apps
  --recovery-key-type k256|p256   curve of the recovery key (default k256)
  --state-file FILE          progress record (default <export-dir>/migration-state.json)
  --accept-state-loss        continue although the Space has a member list or other writers that cannot be moved
  --keep-rotation-key DIDKEY keep this rotation key in the identity (repeat), e.g. a standby home's key. The old home's key must not be kept
  --allow-insecure           accept http:// addresses (private test networks only)

Secrets are read from the environment, never from options:
  ODP_MIGRATE_SOURCE_PASSWORD   password of the account on the source
  ODP_MIGRATE_SOURCE_IDENTIFIER login name on the source (default: the DID)
  ODP_MIGRATE_DEST_PASSWORD     password the account will have on the destination
  ODP_MIGRATE_INVITE_CODE       a one-use invite for the destination (create-account)
  ODP_MIGRATE_RECOVERY_KEY      the person's own rotation private key as 64 hex characters (switch-identity)
`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    did: { type: 'string' }, source: { type: 'string' }, dest: { type: 'string' }, 'export-dir': { type: 'string' },
    handle: { type: 'string' }, email: { type: 'string' }, 'plc-url': { type: 'string' },
    space: { type: 'string', multiple: true }, collection: { type: 'string', multiple: true },
    'allowed-app': { type: 'string', multiple: true }, 'recovery-key-type': { type: 'string' },
    'state-file': { type: 'string' }, 'allow-insecure': { type: 'boolean' }, 'accept-state-loss': { type: 'boolean' }, 'keep-rotation-key': { type: 'string', multiple: true }, help: { type: 'boolean' },
  },
})
const command = positionals[0]
if (values.help || !command) { process.stdout.write(usage); process.exit(command ? 0 : 2) }

try {
  const config = buildConfig({
    did: values.did, source: values.source, dest: values.dest, exportDir: values['export-dir'], handle: values.handle,
    email: values.email, plcUrl: values['plc-url'], space: values.space, collection: values.collection,
    allowedApp: values['allowed-app'], recoveryKeyType: values['recovery-key-type'], stateFile: values['state-file'],
    allowInsecure: values['allow-insecure'], acceptStateLoss: values['accept-state-loss'], keepRotationKey: values['keep-rotation-key'],
  })
  if (command === 'plan') console.log(plan(config))
  else if (command === 'run') await runAll(config)
  else if (command === 'verify') { const problems = await verify(config); if (problems.length) process.exit(1) }
  else if (command === 'deactivate-source') await deactivateSource(config)
  else if (STEP_FUNCTIONS[command]) await STEP_FUNCTIONS[command](config)
  else { process.stderr.write(`Unknown command: ${command}\n\n${usage}`); process.exit(2) }
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exit(1)
}
