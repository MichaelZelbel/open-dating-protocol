#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { buildConfig, deactivateSource, planMove, runAll, STEP_FUNCTIONS, switchBack, verify } from './lib.mjs'

const usage = `Move an Open Dating Protocol account, with the same DID, to another Spaces home.

Usage: node migrate.mjs <command> [options]

Commands
  plan              ask the source which Spaces the account has, print what will happen, change nothing
  run               export, create-account, switch-identity, activate, import-spaces, verify (never deactivates the source)
  export | create-account | switch-identity | activate | import-spaces | verify
                    one step; each can be repeated
  deactivate-source switch the old account off, only after a clean verify and while the source holds nothing new
  switch-back       when the new home fails: point the identity at the source again, exactly as before the move

A SPACE is written as profile, chats, TYPE/KEY or its whole address at:space/DID/TYPE/KEY.

Options
  --did DID                  the account (did:plc:...)
  --source URL               the home it leaves
  --dest URL                 the home it moves to
  --export-dir DIR           where the export goes. It holds the account's private data: keep it outside any git
                             checkout, on an encrypted drive, and delete it once the account is verified
  --handle HANDLE            the handle on the destination (create-account)
  --email ADDRESS            the account's email (create-account)
  --plc-url URL              identity directory, default https://plc.directory. Test runs MUST pass a private one
  --space SPACE              a Space to move (repeat). Default: the profile, the chats and the intimate tags the source holds.
                             Any other Space stops the move until it is named here or with --leave-space
  --leave-space SPACE        leave this Space on the source on purpose (repeat). It is lost when the source is switched off
  --source-alpha             the source home still runs the Spaces alpha: ask it for Spaces in the alpha form and read its
                             answers as beta addresses. The beta cannot import the alpha's archives, so the records are
                             read and written one by one
  --convert-alpha-content    with --source-alpha: rewrite every record value that is exactly an alpha-form Space or
                             Space-record address (a listing's profile field) to the beta form; nothing else is changed
  --accept-alpha-content     migrate records that hold an alpha address inside their content as they are (not rewritten).
                             Without it such a record stops the export
  --collection NSID          has no effect any more: every collection is moved and compared
  --allowed-app URL|none     the apps the profile Space admits on the destination (repeat). Needed when its policy names apps
  --allowed-app SPACE=URL|none   the same for exactly this Space (repeat). Only this form can name an app for the chats, and
                             only the backup home that reads them on the source. Default for the chats: none
  --recovery-key-type k256|p256   curve of the recovery key (default k256)
  --state-file FILE          progress record (default <export-dir>/migration-state.json)
  --overwrite-destination SPACE|public   import this Space (or the public repository) again and DESTROY everything that was
                             written in it on the destination since. Without it a finished import is never repeated
  --source-gone              switch-identity: the source is gone for good (no answer, or only its web server answers), move
                             with the export as it is. Then finish with run
  --accept-state-loss        continue although the Space has a member list or other writers that cannot be moved
  --keep-rotation-key DIDKEY keep this rotation key, which the identity has now (repeat), e.g. a standby home's key. The old home's key must not be kept
  --allow-insecure           accept http:// addresses (private test networks only)

Secrets are read from the environment, never from options:
  ODP_MIGRATE_SOURCE_PASSWORD   password of the account on the source
  ODP_MIGRATE_SOURCE_IDENTIFIER login name on the source (default: the DID)
  ODP_MIGRATE_DEST_PASSWORD     password the account will have on the destination
  ODP_MIGRATE_INVITE_CODE       a one-use invite for the destination (create-account)
  ODP_MIGRATE_RECOVERY_KEY      the person's own rotation private key as 64 hex characters (switch-identity, switch-back)
  ODP_MIGRATE_DEST_BYPASS_KEY   optional: the destination's PDS_RATE_LIMIT_BYPASS_KEY, sent to the destination only
  ODP_MIGRATE_DEST_BYPASS_KEY_FILE   optional: a file that holds it (the key alone, or the destination's pds.env)
`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    did: { type: 'string' }, source: { type: 'string' }, dest: { type: 'string' }, 'export-dir': { type: 'string' },
    handle: { type: 'string' }, email: { type: 'string' }, 'plc-url': { type: 'string' },
    space: { type: 'string', multiple: true }, 'leave-space': { type: 'string', multiple: true }, 'overwrite-destination': { type: 'string', multiple: true }, 'source-gone': { type: 'boolean' }, collection: { type: 'string', multiple: true },
    'allowed-app': { type: 'string', multiple: true }, 'recovery-key-type': { type: 'string' },
    'state-file': { type: 'string' }, 'source-alpha': { type: 'boolean' }, 'accept-alpha-content': { type: 'boolean' }, 'convert-alpha-content': { type: 'boolean' }, 'allow-insecure': { type: 'boolean' }, 'accept-state-loss': { type: 'boolean' }, 'keep-rotation-key': { type: 'string', multiple: true }, help: { type: 'boolean' },
  },
})
const command = positionals[0]
if (values.help || !command) { process.stdout.write(usage); process.exit(command ? 0 : 2) }

try {
  const config = buildConfig({
    did: values.did, source: values.source, dest: values.dest, exportDir: values['export-dir'], handle: values.handle,
    email: values.email, plcUrl: values['plc-url'], space: values.space, leaveSpace: values['leave-space'], overwriteDestination: values['overwrite-destination'], sourceGone: values['source-gone'],
    allowedApp: values['allowed-app'], recoveryKeyType: values['recovery-key-type'], stateFile: values['state-file'],
    allowInsecure: values['allow-insecure'], sourceAlpha: values['source-alpha'], acceptAlphaContent: values['accept-alpha-content'], convertAlphaContent: values['convert-alpha-content'], acceptStateLoss: values['accept-state-loss'], keepRotationKey: values['keep-rotation-key'],
  })
  if (command === 'plan') console.log(await planMove(config))
  else if (command === 'run') await runAll(config)
  else if (command === 'verify') { const problems = await verify(config); if (problems.length) process.exit(1) }
  else if (command === 'deactivate-source') await deactivateSource(config)
  else if (command === 'switch-back') await switchBack(config)
  else if (STEP_FUNCTIONS[command]) await STEP_FUNCTIONS[command](config)
  else { process.stderr.write(`Unknown command: ${command}\n\n${usage}`); process.exit(2) }
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exit(1)
}
