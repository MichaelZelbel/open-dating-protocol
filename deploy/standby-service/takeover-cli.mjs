import { loadConfig } from './config.mjs'
import { abortTakeover, takeover, takeoverPlan } from './takeover.mjs'
import { openStore } from './store.mjs'
import { syncEnrollment } from './sync.mjs'

// Operator command. Run on the standby host with the service's environment:
//   node takeover-cli.mjs list
//   node takeover-cli.mjs plan <did>            what would happen, changes nothing
//   node takeover-cli.mjs run <did> [--force]   take the account over
//   node takeover-cli.mjs abort <did>           undo a takeover that stopped before the identity moved
// run refuses while the primary home answers its health check unless --force is given.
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
    const plan = await takeoverPlan(ctx, did, { force: flags.includes('--force') })
    console.log(JSON.stringify({ did, primaryReachable: plan.reachable, allowedApps: plan.allowedApps, skippedApps: plan.skippedApps, newHandleLabel: plan.handleLabel }, null, 2))
  } else if (command === 'run' && did) {
    const result = await takeover(ctx, did, { force: flags.includes('--force'), log })
    console.log(JSON.stringify(result, null, 2))
  } else if (command === 'abort' && did) {
    console.log(JSON.stringify(await abortTakeover(ctx, did)))
  } else if (command === 'sync' && did) {
    console.log(JSON.stringify(await syncEnrollment(ctx, store.get(did), { force: true })))
  } else {
    console.error('Usage: takeover-cli.mjs list | plan <did> | run <did> [--force] | abort <did> | sync <did>')
    process.exitCode = 2
  }
} catch (error) {
  console.error(`Failed: ${error.message}`)
  process.exitCode = 1
}
