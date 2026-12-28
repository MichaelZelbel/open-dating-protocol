import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { OLD_PDS, PUBLIC_PDS, assertTakenOver, startStandby } from './fake-homes.mjs'
import { abortTakeover, takeover } from './takeover.mjs'

// A takeover and an abort, killed at every moment that leaves something different behind: after each request and each
// saved change, and before the next one where files on disk change in between. Each run is a process of its own that
// ends with SIGKILL, so nothing in it can tidy up. Then the operator goes on.

const operator = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-operator.mjs')
function operate(standby, { command = 'run', kill, options = {} } = {}) {
  const input = JSON.stringify({ command, did: standby.did, config: standby.ctx.config, oldHome: `${standby.ctx.config.accountsOrigin}/old-home`, kill, options })
  return new Promise((resolve, reject) => {
    // Some Node 24 versions announce that SQLite is experimental; that is no error of the operator command.
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', operator, input], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', data => { out += data })
    child.stderr.on('data', data => { err += data })
    child.on('error', reject)
    child.on('close', (code, signal) => resolve({ code, signal, err, events: out.split('\n').filter(Boolean).map(line => line.replace(/^\d+ /, '')) }))
  })
}
async function inParallel(items, task) {
  const waiting = [...items]
  const worker = async () => { while (waiting.length) await task(waiting.shift()) }
  await Promise.all(Array.from({ length: Math.min(8, Math.max(2, os.availableParallelism())) }, worker))
}
const moments = (events, filesBefore) => events.flatMap((name, index) => [
  ...(filesBefore(name, events[index - 1] ?? '') ? [{ when: 'before', n: index + 1, name }] : []), { when: 'after', n: index + 1, name },
])
const refusal = promise => promise.then(() => 'allowed', error => error.code ?? error.message)

// Nothing of an unfinished takeover is left: not in the identity, not on this home, not in the standby's own files.
function assertUndone(standby) {
  const { world, state, did, store } = standby
  const entry = world.entry()
  assert.equal(entry.services.atproto_pds.endpoint, OLD_PDS)
  assert.equal(entry.verificationMethods.atproto, state.keys.primary.did)
  assert.equal(world.account(), undefined)
  const row = store.get(did)
  assert.deepEqual([row.status, row.takeover_state], ['active', null])
  assert(!fs.existsSync(`${store.dir(did)}.takeover`) && !fs.existsSync(`${store.dir(did)}.takeover.partial`))
  assert(fs.existsSync(path.join(store.dir(did), 'records.json')), 'the copy itself stays')
}

let start, events
before(async () => {
  start = await startStandby()
  const whole = await start.fork()
  try {
    const run = await operate(whole)
    assert.equal(run.code, 0, run.err)
    assertTakenOver(assert, whole)
    events = run.events
  } finally { await whole.close() }
})
after(() => start.close())

test('a takeover killed at any moment is finished by the next run, or undone by an abort before the identity moved', async () => {
  // The run really goes through every step, or the moments below would not be all of them.
  for (const step of ['temp-key', 'account', 'public', 'identity', 'activated', 'restored', 'chats']) assert(events.includes(`save takeover-running ${step}`), step)
  // The snapshot is made right after the first save.
  await inParallel(moments(events, (name, previous) => previous.startsWith('save')), async kill => {
    const where = `killed ${kill.when} event ${kill.n} (${kill.name})`
    const standby = await start.fork()
    try {
      const killed = await operate(standby, { kill })
      assert.equal(killed.signal ?? killed.code, os.platform() === 'win32' ? 1 : 'SIGKILL', `${where}: ${killed.err}`)
      const { status } = standby.store.get(standby.did)
      const other = await standby.fork()
      try {
        // Way one: run again.
        if (status !== 'taken-over') await takeover(standby.ctx, standby.did)
        assertTakenOver(assert, standby)
        // Way two: abort. After the identity moved it says so, and the run can still be finished.
        if (status !== 'takeover-running') return
        if (other.world.entry().services.atproto_pds.endpoint === PUBLIC_PDS) assert.equal(await refusal(abortTakeover(other.ctx, other.did)), 'TooLate')
        else {
          assert.equal((await abortTakeover(other.ctx, other.did)).aborted, true)
          assertUndone(other)
        }
        await takeover(other.ctx, other.did)
        assertTakenOver(assert, other)
      } finally { await other.close() }
    } catch (error) {
      error.message = `${where}: ${error.message}`
      throw error
    } finally { await standby.close() }
  })
})

test('a takeover killed after every single saved step still ends right', async () => {
  const standby = await start.fork()
  try {
    let runs = 0
    let before = ''
    let save = 1
    while (standby.store.get(standby.did).status !== 'taken-over') {
      assert((runs += 1) < 20, 'every run gets one step further')
      const { err } = await operate(standby, { kill: { save } })
      assert.equal(err, '')
      // A run that was killed right before it asks for the account saves the same once more: let it go one further.
      const now = standby.store.get(standby.did).takeover_state
      save = now === before ? 2 : 1
      before = now
    }
    assert(runs >= 10, `${runs} runs`)
    assertTakenOver(assert, standby)
  } finally { await standby.close() }
})

test('an abort killed at any moment is finished by the next abort', async () => {
  const ready = await start.fork()
  try {
    // The last moment an abort is possible: everything is done except pointing the identity here.
    await operate(ready, { kill: { when: 'after', n: events.indexOf('save takeover-running public') + 1 } })
    assert.equal(JSON.parse(ready.store.get(ready.did).takeover_state).step, 'public')
    const whole = await ready.fork()
    let steps
    try {
      const run = await operate(whole, { command: 'abort' })
      assert.equal(run.code, 0, run.err)
      assertUndone(whole)
      steps = run.events
    } finally { await whole.close() }
    // The snapshot goes right before the last save.
    await inParallel(moments(steps, name => name.startsWith('save')), async kill => {
      const standby = await ready.fork()
      try {
        await operate(standby, { command: 'abort', kill })
        if (standby.store.get(standby.did).status !== 'active') await abortTakeover(standby.ctx, standby.did)
        assertUndone(standby)
        await takeover(standby.ctx, standby.did)
        assertTakenOver(assert, standby)
      } catch (error) {
        error.message = `killed ${kill.when} event ${kill.n} (${kill.name}): ${error.message}`
        throw error
      } finally { await standby.close() }
    })
  } finally { await ready.close() }
})
