import { loadConfig } from './config.mjs'
import { abortTakeover, takeover, takeoverPlan } from './takeover.mjs'
import { openStore } from './store.mjs'

// Operator command. Run on the standby host with the service's environment:
//   node takeover-cli.mjs list
//   node takeover-cli.mjs plan <did>            what would happen, changes nothing
//   node takeover-cli.mjs run <did> [--force] [--accept-old-copy]   take the account over
//   node takeover-cli.mjs abort <did>           undo a takeover that stopped before the identity moved
// run refuses while the primary home answers at all (also with an error), unless --force is given, and it
// refuses until this standby's own polling has seen the home down for ODP_STANDBY_MIN_PRIMARY_DOWN_MINUTES
// (default 30). It also refuses a copy that was not current when the home went down, unless --accept-old-copy
// is given: --force alone does not accept an old copy. Only one run or abort per member at a time.
const [command, did, ...flags] = process.argv.slice(2)
const config = loadConfig(process.env, { admin: true })
const store = openStore(config.dataDir)
const ctx = { config, store }
const log = line => console.log(line)
try {
  if (command === 'list') {
    for (const e of store.all('active')) {
      console.log(`${e.did} app=${e.app_id} synced=${e.last_synced_at ? new Date(e.last_synced_at).toISOString() : 'never'} primaryDownSince=${e.primary_down_since ? new Date(e.primary_down_since).toISOString() : '-'}`)
    }
  } else if (command === 'plan' && did) {
    const plan = await takeoverPlan(ctx, did, { force: flags.includes('--force'), acceptOldCopy: flags.includes('--accept-old-copy') })
    const iso = ms => (ms == null ? null : new Date(ms).toISOString())
    console.log(JSON.stringify({
      did, primaryReachable: plan.reachable,
      primaryCheck: plan.probe ? { result: plan.probe.state, status: plan.probe.status ?? null, attempts: plan.probe.attempts } : 'resuming a takeover that already started',
      primaryDownSince: iso(plan.e.primary_down_since), primaryDownMinutes: plan.downForMs == null ? null : Math.round(plan.downForMs / 60000),
      copy: {
        contentLastChanged: iso(plan.copy.lastChangedAt), lastConfirmedUpToDate: iso(plan.copy.lastVerifiedAt),
        confirmedMinutesAgo: plan.copy.verifiedAgoMs == null ? null : Math.round(plan.copy.verifiedAgoMs / 60000),
        minutesBeforeOutage: plan.copy.gapBeforeOutageMs == null ? null : Math.round(plan.copy.gapBeforeOutageMs / 60000),
        old: plan.copy.old,
      },
      allowedApps: plan.allowedApps, skippedApps: plan.skippedApps, newHandleLabel: plan.handleLabel,
    }, null, 2))
  } else if (command === 'run' && did) {
    const result = await takeover(ctx, did, { force: flags.includes('--force'), acceptOldCopy: flags.includes('--accept-old-copy'), skipChats: flags.includes('--skip-chats'), log })
    console.log(JSON.stringify(result, null, 2))
  } else if (command === 'abort' && did) {
    console.log(JSON.stringify(await abortTakeover(ctx, did)))
  } else {
    console.error('Usage: takeover-cli.mjs list | plan <did> [--force] [--accept-old-copy] | run <did> [--force] [--accept-old-copy] [--skip-chats] | abort <did>')
    process.exitCode = 2
  }
} catch (error) {
  console.error(`Failed: ${error.message}`)
  process.exitCode = 1
}
