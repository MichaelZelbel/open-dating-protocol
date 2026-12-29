import { cidDigestHex, didPattern } from './common.mjs'
import { loadConfig } from './config.mjs'
import { abortTakeover, removeMember, takeover, takeoverPlan } from './takeover.mjs'
import { chatsWaiting, openStore } from './store.mjs'

// Operator command. Run on the standby host with the service's environment:
//   node takeover-cli.mjs list                  every member, also those with an unfinished takeover
//   node takeover-cli.mjs plan <did>            what would happen, changes nothing
//   node takeover-cli.mjs run <did> [--force] [--accept-old-copy]   take the account over
//   node takeover-cli.mjs abort <did>           undo a takeover that stopped before the identity moved
//   node takeover-cli.mjs remove <did> [--force]   delete everything held for a member whose app cannot do it
// run refuses while the primary home answers at all (also with an error), unless --force is given, and it
// refuses until this standby's own polling has seen the home down for ODP_STANDBY_MIN_PRIMARY_DOWN_MINUTES
// (default 30). It also refuses a copy that was not current when the home went down, unless --accept-old-copy
// is given: --force alone does not accept an old copy. Only one run or abort per member at a time.
// run again goes on with a takeover that stopped. More flags of run, for when a step keeps failing:
//   --skip-chats        hand the account over now; the chats stay in the copy until run is started again
//   --skip-public-repo  go on without the public repository, which is then lost
//   --skip-media <cid>  go on without this one media file (give it once for each file); the message of a stopped run
//                       names the files that need it
//   --reset-password    only for skipped chats: set the handed-over password back when it was changed since
// remove refuses while the member's app still counts on the backup; --force is for an app that is gone for good.
// Anything this command does not know is refused before it does anything: a mistyped flag must never start a takeover.
const FLAGS = {
  list: [], abort: [],
  plan: ['--force', '--accept-old-copy'],
  run: ['--force', '--accept-old-copy', '--skip-chats', '--skip-public-repo', '--skip-media', '--reset-password'],
  remove: ['--force'],
}
const USAGE = `Usage: takeover-cli.mjs ${Object.entries(FLAGS).map(([name, flags]) => [name, ...(name === 'list' ? [] : ['<did>']), ...flags.map(flag => `[${flag}${flag === '--skip-media' ? ' <cid>' : ''}]`)].join(' ')).join(' | ')}`
const [command, ...given] = process.argv.slice(2)
const did = command === 'list' ? undefined : given.shift()
const skipMedia = []
for (let at; command === 'run' && (at = given.indexOf('--skip-media')) >= 0;) skipMedia.push(given.splice(at, 2)[1])
const wrong = !Object.hasOwn(FLAGS, command ?? '') ? `Unknown command: ${command ?? '(none)'}`
  : command !== 'list' && !didPattern.test(did ?? '') ? `Not an identity (did:plc:...): ${did ?? '(none)'}`
    : skipMedia.filter(cid => !cidDigestHex(cid)).map(cid => `--skip-media needs the name of a media file (bafkrei...): ${cid ?? '(none)'}`)[0]
      ?? given.filter(item => !FLAGS[command].includes(item)).map(item => `Unknown argument for ${command}: ${item}`)[0]
if (wrong) {
  console.error(`${wrong}\n${USAGE}`)
  process.exit(2)
}
const flag = name => given.includes(name)

const config = loadConfig(process.env, { admin: true })
const store = openStore(config.dataDir)
const ctx = { config, store }
const log = line => console.log(line)
const iso = ms => (ms == null ? null : new Date(ms).toISOString())
try {
  if (command === 'list') {
    for (const e of store.everyone()) {
      const parts = [
        e.did, `status=${e.status}`, `app=${e.app_id}`, `synced=${iso(e.last_synced_at) ?? 'never'}`, `confirmed=${iso(e.last_ok_at) ?? 'never'}`,
        `primaryDownSince=${iso(e.primary_down_since) ?? '-'}`, `failedChecks=${e.fail_count}`,
      ]
      if (e.status === 'takeover-running') parts.push(`step=${e.takeover_state ? JSON.parse(e.takeover_state).step : 'start'}`)
      if (chatsWaiting(e, store.dir(e.did))) parts.push(`chatsWaiting=${e.chat_records}`)
      // Last, because it is free text: why the last check failed.
      if (e.fail_count > 0 && e.last_error) parts.push(`lastError=${JSON.stringify(e.last_error)}`)
      console.log(parts.join(' '))
    }
  } else if (command === 'plan') {
    const plan = await takeoverPlan(ctx, did, { force: flag('--force'), acceptOldCopy: flag('--accept-old-copy') })
    const resuming = plan.e.status !== 'active'
    console.log(JSON.stringify({
      did, primaryReachable: plan.reachable, ...(resuming ? { resumesAfterStep: plan.state.step } : {}), ...(plan.chatsOnly ? { onlyTheChatsAreLeft: true } : {}),
      primaryCheck: plan.probe ? { result: plan.probe.state, status: plan.probe.status ?? null, attempts: plan.probe.attempts } : 'the identity already points at this home, so the old home does not matter any more',
      primaryDownSince: iso(plan.e.primary_down_since), primaryDownMinutes: plan.downForMs == null ? null : Math.round(plan.downForMs / 60000),
      copy: {
        contentLastChanged: iso(plan.copy.lastChangedAt), lastConfirmedUpToDate: iso(plan.copy.lastVerifiedAt),
        confirmedMinutesAgo: plan.copy.verifiedAgoMs == null ? null : Math.round(plan.copy.verifiedAgoMs / 60000),
        minutesBeforeOutage: plan.copy.gapBeforeOutageMs == null ? null : Math.round(plan.copy.gapBeforeOutageMs / 60000),
        old: plan.copy.old,
      },
      allowedApps: plan.allowedApps, skippedApps: plan.skippedApps, newHandles: plan.handles,
    }, null, 2))
  } else if (command === 'run') {
    const result = await takeover(ctx, did, {
      force: flag('--force'), acceptOldCopy: flag('--accept-old-copy'), skipChats: flag('--skip-chats'), skipPublicRepo: flag('--skip-public-repo'), skipMedia, resetPassword: flag('--reset-password'), log,
    })
    console.log(JSON.stringify(result, null, 2))
  } else if (command === 'remove') {
    console.log(JSON.stringify(await removeMember(ctx, did, { force: flag('--force') }), null, 2))
  } else {
    console.log(JSON.stringify(await abortTakeover(ctx, did), null, 2))
  }
} catch (error) {
  console.error(`Failed: ${error.message}`)
  process.exitCode = 1
}
