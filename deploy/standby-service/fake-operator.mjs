import { writeSync } from 'node:fs'
import { openStore } from './store.mjs'
import { abortTakeover, takeover } from './takeover.mjs'

// Test help only: one operator command in a process of its own, against the made-up world of fake-homes.mjs, that can
// be killed at an exact moment. A request it sends and a change it saves are "events". `kill: { when, n }` ends the
// process with SIGKILL right before or right after event number n (`kill: { save }`: right after that many saved
// changes), so no `catch` and no `finally` runs, as when the machine loses power. Every event is named on standard
// output.
const { command, did, config, oldHome, kill, options } = JSON.parse(process.argv[2])

let events = 0
let saves = 0
const event = (when, name) => {
  if (when === 'before') events += 1
  else writeSync(1, `${events} ${name}\n`)
  if (kill?.when === when && kill.n === events) process.kill(process.pid, 'SIGKILL')
}
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init) => {
  const name = `${init?.method ?? 'GET'} ${new URL(url).pathname.replace('/xrpc/', '')}`
  event('before', name)
  const response = await realFetch(url, init)
  // The answer is complete here, but the takeover has not seen it yet.
  const whole = new Response(await response.arrayBuffer(), { status: response.status, headers: response.headers })
  event('after', name)
  return whole
}
const store = openStore(config.dataDir)
const update = store.update
store.update = (identity, patch) => {
  const name = `save ${patch.status} ${patch.takeover_state ? JSON.parse(patch.takeover_state).step : ''}`
  event('before', name)
  update(identity, patch)
  event('after', name)
  saves += 1
  if (kill?.save === saves) process.kill(process.pid, 'SIGKILL')
}
const ctx = { store, config, probePrimary: async () => (await realFetch(oldHome)).json() }
await (command === 'abort' ? abortTakeover(ctx, did) : takeover(ctx, did, options))
