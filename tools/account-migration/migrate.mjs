#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { buildConfig, deactivateSource, plan, runAll, STEP_FUNCTIONS, verify } from './lib.mjs'

const usage = `Move an Open Dating Protocol account, with the same DID, to another Spaces home.

Usage: node migrate.mjs <command> [options]

Commands
  plan              print what will happen, change nothing
  run               export, create-account, switch-identity, activate, import-spaces, verify (never deactivates the source)
  export | create-account | switch-identity | activate | import-spaces | verify
                    one step; each can be repeated
  deactivate-source switch the old account off, only after a clean verify
  rollback-identity put the identity back as export/plc-before.json says (a move called off after switch-identity)

Options
  --did DID                  the account (did:plc:...)
  --source URL               the home it leaves
  --dest URL                 the home it moves to
  --export-dir DIR           where the export goes. It holds the account's private data: keep it outside any git
                             checkout, on an encrypted drive, and delete it once the account is verified
  --handle HANDLE            the handle on the destination (create-account)
  --email ADDRESS            the account's email (create-account)
  --plc-url URL              identity directory, default https://plc.directory. Test runs MUST pass a private one
  --space AT-URI             a Space to move (repeat), in the beta form at:space/DID/TYPE/KEY. Default: the dating Space "profile"
  --source-alpha             the source home still runs the Spaces alpha: ask it for Spaces in the alpha form and read its
                             answers as beta addresses. The beta cannot import the alpha's archives, so the records are
                             read and written one by one. Refuses a record that holds an alpha address inside its content
  --convert-alpha-content    with --source-alpha: rewrite every record value that is exactly an alpha-form Space or
                             Space-record address (a listing's profile field) to the beta form; nothing else is changed
  --accept-alpha-content     with --source-alpha: migrate such records as they are (their content is not rewritten)
  --collection NSID          a record collection to verify (repeat). Default: profile and listing
  --allowed-app URL|none     the apps the destination Space admits (repeat). Needed when the Space policy names apps
  --recovery-key-type k256|p256   curve of the recovery key (default k256)
  --state-file FILE          progress record (default <export-dir>/migration-state.json)
  --accept-state-loss        continue although the Space has a member list or other writers that cannot be moved
  --keep-allowed-apps        the destination answers at the same address as the source (a move onto the same hostname): copy each
                             Space policy's app list unchanged instead of naming the apps again
  --allow-empty-space        verify accepts a Space whose export holds no record (an authority's member-only Space); without it an empty move fails
  --readmit-members          with --source-alpha: put the member list the export kept (members.json) back on the destination Space
  --service-auth-ttl SECONDS export also asks the source for the permission to create the account on the destination and saves it
                             (service-auth.json), so create-account no longer needs the source to answer. Needed when the
                             source is switched off before the destination starts (same hostname)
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
    'state-file': { type: 'string' }, 'source-alpha': { type: 'boolean' }, 'accept-alpha-content': { type: 'boolean' }, 'convert-alpha-content': { type: 'boolean' }, 'allow-insecure': { type: 'boolean' }, 'accept-state-loss': { type: 'boolean' }, 'keep-rotation-key': { type: 'string', multiple: true }, 'keep-allowed-apps': { type: 'boolean' }, 'readmit-members': { type: 'boolean' }, 'allow-empty-space': { type: 'boolean' }, 'service-auth-ttl': { type: 'string' }, help: { type: 'boolean' },
  },
})
const command = positionals[0]
if (values.help || !command) { process.stdout.write(usage); process.exit(command ? 0 : 2) }

try {
  const config = buildConfig({
    did: values.did, source: values.source, dest: values.dest, exportDir: values['export-dir'], handle: values.handle,
    email: values.email, plcUrl: values['plc-url'], space: values.space, collection: values.collection,
    allowedApp: values['allowed-app'], recoveryKeyType: values['recovery-key-type'], stateFile: values['state-file'],
    allowInsecure: values['allow-insecure'], sourceAlpha: values['source-alpha'], acceptAlphaContent: values['accept-alpha-content'], convertAlphaContent: values['convert-alpha-content'], acceptStateLoss: values['accept-state-loss'], keepRotationKey: values['keep-rotation-key'],
    keepAllowedApps: values['keep-allowed-apps'], allowEmptySpace: values['allow-empty-space'], readmitMembers: values['readmit-members'], serviceAuthTtl: values['service-auth-ttl'],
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
