import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { test } from 'node:test'
import { removeEnrollment } from './app-client.mjs'
import { startStandby } from './fake-homes.mjs'
import { withRotationKeys } from './plc.mjs'
import { createService } from './server.mjs'
import { newAttestationKey } from './space-read.mjs'
import { writeCopy } from './store.mjs'
import { abortTakeover, removeMember, takeover } from './takeover.mjs'

// How a member's copy leaves this standby: the app asks for it, or the operator deletes it when the app cannot. The
// homes and the PLC directory are the made-up world of fake-homes.mjs.

const TOKEN = 'app-token-for-tests'
const refusal = promise => promise.then(() => 'allowed', error => error.code ?? error.message)
async function withStandby(task) {
  const standby = await startStandby()
  const { store, did, ctx } = standby
  standby.directoryAnswers = status => { standby.world.hook = ({ to, method }) => (to === 'directory' && method.startsWith('/plc/') ? { status, body: { message: 'DID not available' } } : null) }
  standby.remove = options => removeMember(ctx, did, options)
  standby.left = () => [Boolean(store.get(did)), fs.readdirSync(`${standby.dataDir}/copies`).length]
  // The member's app takes the key of this standby off the identity, the first step of an opt-out.
  standby.takeKeyOff = () => standby.world.recover(data => withRotationKeys(data, data.rotationKeys.filter(key => key !== standby.state.keys.standby.did)))
  try { await task(standby) } finally { await standby.close() }
}
async function withApp(standby, task) {
  const service = createService({ ...standby.ctx.config, port: 0, homeName: 'Test', attestationKey: newAttestationKey('t') })
  service.ctx.store.db.prepare('INSERT INTO apps (id, token_hash) VALUES (?, ?)').run('cherishly', createHash('sha256').update(TOKEN).digest('hex'))
  await new Promise(resolve => service.server.listen(0, '127.0.0.1', resolve))
  try { await task({ url: `http://127.0.0.1:${service.server.address().port}`, token: TOKEN }) } finally {
    await new Promise(resolve => { service.server.close(resolve); service.server.closeAllConnections() })
    service.ctx.store.db.close()
  }
}

test('an app can remove a member whose identity was deleted, and nobody while the directory has trouble', async () => {
  for (const deleted of [404, 410]) {
    await withStandby(async standby => withApp(standby, async svc => {
      for (const trouble of [500, 502, 503, 429, 400, 403]) {
        standby.directoryAnswers(trouble)
        assert.equal(await refusal(removeEnrollment(svc, standby.did)), 'PlcUnavailable', String(trouble))
      }
      assert.deepEqual(standby.left(), [true, 1])
      standby.directoryAnswers(deleted)
      const { receipt } = await removeEnrollment(svc, standby.did)
      assert.deepEqual([receipt.deleted.records, receipt.keyRemovedFromPlc], [2, true])
      assert.deepEqual(standby.left(), [false, 0])
    }))
  }
})

test('the operator removes a member whose identity was deleted, also in the middle of a takeover', async () => {
  await withStandby(async standby => {
    standby.directoryAnswers(503)
    assert.equal(await refusal(standby.remove()), 'PlcUnavailable')
    assert.equal(await refusal(standby.remove({ force: true })), 'PlcUnavailable')
    assert.deepEqual(standby.left(), [true, 1])
    standby.directoryAnswers(410)
    const result = await standby.remove()
    assert.deepEqual([result.removed, result.deleted.records, result.deleted.chatRecords, result.note], [true, 2, 3, undefined])
    assert.deepEqual(standby.left(), [false, 0])
    assert.equal(await refusal(standby.remove()), 'NotEnrolled')
  })
  await withStandby(async standby => {
    standby.world.hook = ({ method }) => (method === 'com.atproto.repo.importRepo' ? { status: 500 } : null)
    await assert.rejects(takeover(standby.ctx, standby.did))
    assert.equal(await refusal(standby.remove({ force: true })), 'TakeoverRunning')
    standby.directoryAnswers(404)
    assert.equal(await refusal(standby.remove()), 'TakeoverRunning')
    const undone = await abortTakeover(standby.ctx, standby.did)
    assert.deepEqual([undone.aborted, undone.signingKeyRestored, undone.account], [true, false, 'deleted'])
    assert.match(undone.notes.join(' '), /identity was deleted/)
    assert.equal((await standby.remove()).removed, true)
    assert.deepEqual([...standby.left(), standby.world.account()], [false, 0, undefined])
  })
})

test('the operator removes no backup an app still counts on, unless the app is gone for good', async () => {
  await withStandby(async standby => {
    const { did, store } = standby
    await assert.rejects(standby.remove(), error => error.code === 'KeyStillInPlc' && error.message.includes(`remove ${did} --force`))
    assert.deepEqual([...standby.left(), store.get(did).status], [true, 1, 'active'])
    const { note } = await standby.remove({ force: true })
    assert(note.includes(standby.state.keys.standby.did), note)
    assert.deepEqual(standby.left(), [false, 0])
  })
  await withStandby(async standby => {
    await standby.takeKeyOff()
    assert.equal((await standby.remove()).note, undefined)
    assert.deepEqual(standby.left(), [false, 0])
  })
  // The account lives here now, and the app has not collected its way in yet.
  await withStandby(async standby => {
    await takeover(standby.ctx, standby.did, { skipChats: true })
    await assert.rejects(standby.remove(), error => error.code === 'NotAcknowledged' && /chats .* only/.test(error.message))
    assert.equal(standby.left()[1], 2)
    await standby.remove({ force: true })
    assert.deepEqual(standby.left(), [false, 0])
    assert.equal(standby.world.account().active, true, 'the account itself stays')
  })
})

test('a removal can be repeated, and a copy that the service was just writing goes as well', async t => {
  await withStandby(async standby => {
    const { did, store } = standby
    const dir = store.dir(did)
    const { rmSync } = fs
    const refuse = t.mock.method(fs, 'rmSync', (file, ...rest) => {
      if (file === dir) throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' })
      return rmSync(file, ...rest)
    })
    await assert.rejects(standby.remove({ force: true }), /EBUSY.*again/)
    refuse.mock.restore()
    assert.equal(store.get(did).status, 'removing', 'no check writes a copy for this member any more')
    assert.equal(await refusal(takeover(standby.ctx, did)), 'NotEnrolled')
    const removal = standby.remove({ force: true })
    setTimeout(() => writeCopy(dir, { records: [], blobs: new Map(), manifest: { did, blobs: [] } }), 200)
    await removal
    assert.deepEqual(standby.left(), [false, 0])
    // A folder without an enrolment, for example after the database was put back from an older backup.
    writeCopy(dir, { records: [], blobs: new Map(), manifest: { did, blobs: [] } })
    assert.equal((await standby.remove()).removed, true)
    assert.deepEqual(standby.left(), [false, 0])
  })
})
