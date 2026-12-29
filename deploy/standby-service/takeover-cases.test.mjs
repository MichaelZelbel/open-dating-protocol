import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { acknowledgeTakeover } from './app-client.mjs'
import { contentDigest } from './common.mjs'
import { APP_CLIENT, OLD_PDS, SHARED_CLIENT, assertTakenOver, chatRecords, heldRecords, homePolicy, pictureCid, profileRecords, startStandby } from './fake-homes.mjs'
import { createService } from './server.mjs'
import { chatSpace, newAttestationKey, ownerSpace } from './space-read.mjs'
import { destroyCopy, readChats, readCopy, writeChats, writeCopy, writeSealedFile } from './store.mjs'
import { abortTakeover, leaveMediaOut, takeover, takeoverPlan } from './takeover.mjs'

// What can happen to a member around a takeover that stopped, was skipped in part, or met something unexpected. The
// homes, the PLC directory and the member are the made-up world of fake-homes.mjs.

const THIRD_PDS = 'https://third.example'
const refusal = promise => promise.then(() => 'allowed', error => error.code ?? error.message)
const stateOf = standby => JSON.parse(standby.store.get(standby.did).takeover_state)
async function withStandby(options, task) {
  const standby = await startStandby(options)
  const lines = []
  standby.lines = lines
  standby.run = (flags = {}) => takeover(standby.ctx, standby.did, { log: line => lines.push(line), ...flags })
  standby.abort = () => abortTakeover(standby.ctx, standby.did)
  // From the first request for which `match` is true every request fails, as when the machine or the home stops there.
  standby.stopAt = async match => {
    standby.world.hook = request => (match(request) ? { status: 500, body: { error: 'InternalServerError', message: 'stopped by the test' } } : null)
    await assert.rejects(standby.run(), /stopped by the test|HTTP 500/)
    standby.world.hook = null
  }
  try { await task(standby) } finally { await standby.close() }
}
const asks = (method, times = 1) => { let seen = 0; return request => { if (request.method === method) seen += 1; return seen >= times } }
// The step a run has saved when the next request fails.
const STOPS = {
  'temp-key': () => asks('com.atproto.server.createInviteCode'),
  account: () => asks('com.atproto.repo.importRepo'),
  public: () => asks('com.atproto.identity.getRecommendedDidCredentials'),
  identity: () => asks('com.atproto.server.activateAccount'),
  activated: () => asks('com.atproto.space.createSpace'),
  restored: () => asks('com.atproto.space.createSpace', 2),
}

// ---- the policy of a Space that already exists

test('a Space from an earlier run gets the policy of this run before a record goes in, narrower or wider', async () => {
  for (const { sharedNow, allowedApps } of [
    { sharedNow: ['city-walks'], allowedApps: [SHARED_CLIENT, APP_CLIENT] },
    { sharedNow: [], allowedApps: [APP_CLIENT] },
    { sharedNow: ['city-walks', 'late-app'], allowedApps: [SHARED_CLIENT, 'https://late.example/client.json', APP_CLIENT] },
  ]) {
    await withStandby({}, async standby => {
      await standby.stopAt(asks('com.atproto.space.importRepo'))
      const { state, store, did } = standby
      state.apps.push({ id: 'late-app', clientId: 'https://late.example/client.json' })
      store.update(did, { shared_apps: JSON.stringify(sharedNow) })
      state.writes.length = 0
      await standby.run()
      assertTakenOver(assert, standby, { allowedApps })
    })
  }
})

test('a chat Space that is open to any app is closed before a chat goes in, and a home that keeps it open gets nothing', async () => {
  await withStandby({}, async standby => {
    const { world, state, did } = standby
    await standby.stopAt(STOPS.restored())
    // `allowedApps` left out means any app: this is wider than the empty list, not the same.
    world.account().spaces[chatSpace(did)] = { policy: { ...homePolicy([]), publicRead: true, allowedApps: undefined }, records: {} }
    world.hook = ({ method }) => (method === 'com.atproto.space.updateSpace' ? { status: 200 } : null)
    await assert.rejects(standby.run(), /policy/)
    assert.equal(state.writes.filter(write => write.space === chatSpace(did)).length, 0)
    world.hook = null
    await standby.run()
    assertTakenOver(assert, standby)
  })
})

test('a member who has been in the account keeps the policy they set for the profile and for the chats', async () => {
  await withStandby({}, async standby => {
    const { world, did } = standby
    await standby.stopAt(asks('com.atproto.space.importRepo'))
    // The member resets the password, takes the shared app off the profile and allows a backup of the chats.
    const backup = 'https://backup.example/client.json'
    const account = world.account()
    account.password = 'chosen by the member'
    account.spaces[ownerSpace(did)].policy = homePolicy([APP_CLIENT])
    account.spaces[chatSpace(did)] = { policy: homePolicy([backup]), records: {} }
    const result = await standby.run()
    assert.equal(result.passwordReset, true)
    assert.deepEqual(account.spaces[ownerSpace(did)].policy, homePolicy([APP_CLIENT]), 'the app the member took off stays off')
    assert.deepEqual(account.spaces[chatSpace(did)].policy, homePolicy([backup]))
    assert.deepEqual([heldRecords(standby, ownerSpace(did)).length, heldRecords(standby, chatSpace(did)).length], [profileRecords.length, chatRecords.length])
  })
})

test('records that a home writes itself from the policy of a Space do not hold up a takeover', async () => {
  for (const archives of [true, false]) {
    await withStandby({ archives }, async standby => {
      const { store, did } = standby
      const dir = store.dir(did)
      const published = [{ collection: 'com.atproto.space.policy', rkey: 'self', value: homePolicy([APP_CLIENT]) }, { collection: 'com.atproto.memberspace.member', rkey: 'm1', value: { did } }]
      const [profile, chats] = [[...profileRecords, ...published], [...published, ...chatRecords]]
      const star = (space, records) => (archives ? Buffer.from(JSON.stringify({ space, records })) : null)
      const { manifest } = readCopy(dir)
      writeCopy(dir, { records: profile, blobs: new Map([[pictureCid, null]]), spaceStar: star(ownerSpace(did), profile), manifest: { ...manifest, digest: contentDigest(profile) } })
      writeChats(dir, { records: chats, spaceStar: star(chatSpace(did), chats), manifest: { ...readChats(dir).manifest, digest: contentDigest(chats) } })
      await standby.run()
      assert.equal(assertTakenOver(assert, standby).chats.records, chatRecords.length)
    })
  }
})

// ---- chats that were skipped

const APP_TOKEN = 'app-token-for-tests'
async function withApp(standby, task) {
  const service = createService({ ...standby.ctx.config, port: 0, homeName: 'Test', attestationKey: newAttestationKey('t') })
  service.ctx.store.db.prepare('INSERT OR REPLACE INTO apps (id, token_hash) VALUES (?, ?)').run('cherishly', createHash('sha256').update(APP_TOKEN).digest('hex'))
  await new Promise(resolve => service.server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${service.server.address().port}`
  const call = async (method, route, body) => {
    const response = await fetch(`${base}/v1/standby/enrollments/${standby.did}${route}`, { method, headers: { authorization: `Bearer ${APP_TOKEN}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: response.status, body: await response.json() }
  }
  try { await task({ call, svc: { url: base, token: APP_TOKEN } }) } finally {
    await new Promise(resolve => { service.server.close(resolve); service.server.closeAllConnections() })
    service.ctx.store.db.close()
  }
}
const copyOnDisk = ({ store, did }) => [store.dir(did), `${store.dir(did)}.takeover`].filter(dir => fs.existsSync(dir)).length

test('skipped chats: the app gets the account at once, cannot delete the chats by accident, and a later run brings them back', async () => {
  await withStandby({}, async standby => {
    const { world, did, store } = standby
    const first = await standby.run({ skipChats: true })
    assert.deepEqual(first.chats, { restored: false, skipped: true, records: 0, waiting: 3 })
    assertTakenOver(assert, standby, { chats: [] })
    assert.match(standby.lines.join('\n'), /3 chat records/)
    await withApp(standby, async ({ call, svc }) => {
      assert.deepEqual((await call('GET', '/takeover')).body.chats, first.chats)
      // An app that knows nothing of skipped chats sends no field: refused, and nothing is deleted.
      for (const body of [{}, undefined, { giveUpChats: 'true' }, { giveUpChats: false }]) {
        const answer = await call('POST', '/takeover/ack', body)
        assert.deepEqual([answer.status, answer.body.error], [409, 'ChatsNotRestored'], JSON.stringify(body))
      }
      assert.equal(await refusal(acknowledgeTakeover(svc, did)), 'ChatsNotRestored')
      assert.equal(copyOnDisk(standby), 2)

      // Meanwhile the member uses the account: one chat goes on, one message is changed, and a new backup is allowed.
      const backup = 'https://backup.example/client.json'
      const space = { policy: homePolicy([backup]), records: {} }
      world.account().spaces[chatSpace(did)] = space
      space.records['com.opendatingprotocol.chatMessage/m9'] = { collection: 'com.opendatingprotocol.chatMessage', rkey: 'm9', value: { chat: 'c1', text: 'written after the takeover' } }
      space.records['com.opendatingprotocol.chatMessage/m1'] = { collection: 'com.opendatingprotocol.chatMessage', rkey: 'm1', value: { chat: 'c1', text: 'Hello (edited)' } }

      const later = await standby.run()
      assert.deepEqual([later.chats.restored, later.chats.records, later.chats.written, later.chats.kept, later.chats.removed], [true, 3, 2, 1, 0])
      assert.equal(later.completedAt, first.completedAt)
      const held = heldRecords(standby, chatSpace(did))
      assert.deepEqual(held.map(record => record.rkey), ['c1', 'm1', 'm2', 'm9'])
      assert.equal(held[1].value.text, 'Hello (edited)', 'what the member wrote since is newer than the copy')
      assert.deepEqual(space.policy, homePolicy([backup]), 'the policy the member set stays')
      const row = store.get(did)
      assert.deepEqual([row.status, row.takeover_state], ['taken-over', null])
      assert.equal(await refusal(standby.run()), 'NotEnrolled')

      const done = await call('POST', '/takeover/ack', {})
      assert.deepEqual([done.status, done.body.acknowledged, copyOnDisk(standby)], [200, true, 0])
    })
  })
})

test('skipped chats: the app can give them up in so many words, and nothing waits when there is no chat copy', async () => {
  await withStandby({}, async standby => {
    await standby.run({ skipChats: true })
    await withApp(standby, async ({ svc }) => {
      const answer = await acknowledgeTakeover(svc, standby.did, { giveUpChats: true })
      assert.deepEqual([answer.acknowledged, answer.deleted.chatRecords, copyOnDisk(standby)], [true, 3, 0])
    })
  })
  await withStandby({}, async standby => {
    fs.rmSync(`${standby.store.dir(standby.did)}/chats`, { recursive: true })
    assert.deepEqual((await standby.run({ skipChats: true })).chats, { restored: false, records: 0 })
    await withApp(standby, async ({ call }) => assert.equal((await call('POST', '/takeover/ack', {})).status, 200))
  })
})

test('a deletion that the disk refuses keeps the enrolment and everything the app still needs, and works when it is sent again', async t => {
  await withStandby({}, async standby => {
    const { store, did } = standby
    writeSealedFile(path.join(store.dir(did), 'sealed', 'intimate.json'), { v: 1, ct: 'only here' })
    await standby.run({ skipChats: true })
    await withApp(standby, async ({ call }) => {
      const { rmSync } = fs
      t.mock.method(console, 'error', () => {})
      const refuse = t.mock.method(fs, 'rmSync', (file, ...rest) => {
        if (String(file).includes('.takeover') && fs.existsSync(file)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
        return rmSync(file, ...rest)
      })
      for (let tries = 0; tries < 2; tries += 1) {
        const answer = await call('POST', '/takeover/ack', { giveUpChats: true })
        assert.deepEqual([answer.status, answer.body.error], [503, 'DeleteFailed'])
        assert.match(answer.body.message, /still there.*same call again/)
        const takeover = await call('GET', '/takeover')
        assert.deepEqual([takeover.status, takeover.body.sealed.intimate], [200, { v: 1, ct: 'only here' }])
      }
      refuse.mock.restore()
      const { status, body } = await call('POST', '/takeover/ack', { giveUpChats: true })
      assert.deepEqual([status, body.deleted.sealed, body.deleted.chatRecords, copyOnDisk(standby)], [200, 1, 3, 0])
    })
  })
})

// The two users of a real home: root runs the operator command, another user runs the service and answers the app.
test('root takes over, and the user of the service deletes the copy', { skip: process.getuid?.() !== 0 && 'only root can play both users' }, async () => {
  await withStandby({}, async standby => {
    const { store, did, dataDir } = standby
    const service = { uid: 65534, gid: 65534 }
    for (const name of ['', ...fs.readdirSync(dataDir, { recursive: true })]) fs.lchownSync(path.join(dataDir, name), service.uid, service.gid)
    const asService = task => {
      process.setegid(service.gid)
      process.seteuid(service.uid)
      try { return task() } finally { process.seteuid(0); process.setegid(0) }
    }
    await standby.run({ skipChats: true })
    assert.equal(copyOnDisk(standby), 2)
    // A snapshot that an earlier version left as root's is put right by the next run.
    for (const name of ['', ...fs.readdirSync(snapshotOf(standby), { recursive: true })]) fs.lchownSync(path.join(snapshotOf(standby), name), 0, 0)
    assert.throws(() => asService(() => fs.rmSync(snapshotOf(standby), { recursive: true })), /EACCES/)
    await assert.rejects(standby.run({ skipChats: true, skipMedia: [OTHER_CID] }), /no media file/)
    await standby.run({ skipChats: true })
    assert.equal(asService(() => destroyCopy(store.dir(did))).chatRecords, 3)
    assert.equal(copyOnDisk(standby), 0)
  })
})

test('skipped chats: a password the app or the member changed since is only replaced when the operator says so', async () => {
  for (const older of [false, true]) {
    await withStandby({}, async standby => {
      const { world, store, did } = standby
      await standby.run({ skipChats: true })
      // A takeover finished by an earlier version of this service kept neither the state nor the snapshot.
      if (older) { store.update(did, { takeover_state: null }); fs.rmSync(`${store.dir(did)}.takeover`, { recursive: true }) }
      world.account().password = 'chosen by the member'
      assert.equal(await refusal(standby.run()), 'PasswordChanged')
      assert.equal(world.account().password, 'chosen by the member')
      assert.equal(store.get(did).status, 'taken-over')
      const result = await standby.run({ resetPassword: true })
      assert.equal(result.passwordReset, true)
      assertTakenOver(assert, standby)
    })
  }
})

// ---- the member rescued the identity while a takeover was unfinished

async function moveAway(standby, { keepSigningKey = false } = {}) {
  const key = 'did:key:zQ3shokFTS3brHcDQrn82RUDfCZESWL1ZdCEJwekUDPQiYBme'
  await standby.world.recover(data => ({
    ...data, verificationMethods: keepSigningKey ? data.verificationMethods : { ...data.verificationMethods, atproto: key },
    services: { atproto_pds: { type: 'AtprotoPersonalDataServer', endpoint: THIRD_PDS } },
  }))
  return standby.world.entry()
}

test('a member who moved away with the recovery key is left alone: run refuses, abort only tidies up here', async () => {
  for (const [step, stop] of Object.entries(STOPS)) {
    await withStandby({}, async standby => {
      const { world, store, did } = standby
      await standby.stopAt(stop())
      assert.equal(stateOf(standby).step, step)
      const rescued = await moveAway(standby)
      assert.equal(await refusal(standby.run({ force: true })), 'MovedAway', step)
      const result = await standby.abort()
      assert.deepEqual(world.entry(), rescued, `${step}: the identity stays as the member left it`)
      assert.deepEqual([result.aborted, result.signingKeyRestored], [true, false], step)
      assert.match(result.notes.join(' '), /third\.example/)
      // The account that never went live goes; one that was live may hold something the member wrote, so it stays.
      const live = ['identity', 'activated', 'restored'].includes(step)
      assert.equal(result.account, step === 'temp-key' ? 'none' : live ? 'kept' : 'deleted', step)
      assert.equal(Boolean(world.account()), live, step)
      const row = store.get(did)
      assert.deepEqual([row.status, row.takeover_state, row.primary_down_since], ['active', null, null])
      assert.equal(copyOnDisk(standby), 1, 'the app can now remove the enrolment and with it the copy')
    })
  }
})

test('an outage of the home before does not count for a member who has moved since the last check', async () => {
  await withStandby({}, async standby => {
    const moved = await moveAway(standby)
    const ops = standby.state.ops.length
    assert.equal(await refusal(standby.run()), 'PrimaryNotRecordedDown')
    assert.equal(standby.state.ops.length, ops)
    assert.deepEqual([standby.world.entry(), standby.store.get(standby.did).status], [moved, 'active'])
  })
})

test('a run that goes on here hands nothing over while the identity carries another signing key', async () => {
  for (const step of ['identity', 'activated', 'restored']) {
    await withStandby({}, async standby => {
      const { world, store, did } = standby
      await standby.stopAt(STOPS[step]())
      const setKey = key => world.recover(data => ({ ...data, verificationMethods: { ...data.verificationMethods, atproto: key } }))
      await setKey('did:key:zQ3shokFTS3brHcDQrn82RUDfCZESWL1ZdCEJwekUDPQiYBme')
      await assert.rejects(standby.run(), error => error.code === 'SigningKeyChanged' && error.message.includes(world.account().signing), step)
      assert.deepEqual([store.get(did).status, store.get(did).takeover_result], ['takeover-running', null], step)
      // What the message says to do is enough to finish.
      await setKey(world.account().signing)
      await standby.run()
      assertTakenOver(assert, standby)
    })
  }
})

test('an abort leaves a signing key alone that is not its own, and says what it could not put back', async () => {
  // The member stayed on the old home and gave the identity a new signing key.
  await withStandby({}, async standby => {
    await standby.stopAt(STOPS.public())
    const key = 'did:key:zQ3shokFTS3brHcDQrn82RUDfCZESWL1ZdCEJwekUDPQiYBme'
    await standby.world.recover(data => ({ ...data, verificationMethods: { ...data.verificationMethods, atproto: key } }))
    assert.equal(await refusal(standby.run()), 'IdentityChanged')
    assert.deepEqual([(await standby.abort()).signingKeyRestored, standby.world.entry().verificationMethods.atproto], [false, key])
  })
  // The member took the standby's key off the entry: only the recovery key can put the old signing key back now.
  await withStandby({}, async standby => {
    await standby.stopAt(STOPS.public())
    await standby.world.recover(data => ({ ...data, rotationKeys: data.rotationKeys.filter(item => item !== standby.state.keys.standby.did) }))
    const result = await standby.abort()
    assert.equal(result.signingKeyRestored, false)
    assert(result.notes.join(' ').includes(standby.state.keys.primary.did), 'the key to put back is named')
    assert.equal(standby.store.get(standby.did).status, 'active')
  })
})

test('a rescue in the very moment of the operation wins', async () => {
  for (const step of ['start', 'public']) {
    await withStandby({}, async standby => {
      if (step === 'public') await standby.stopAt(STOPS.public())
      let rescued
      standby.world.hook = async ({ method }) => {
        if (!rescued && method.endsWith('/log/last')) { rescued = true; rescued = await moveAway(standby) }
        return null
      }
      // `log/last` is also what the member's own operation asks for, so the flag above is set before it.
      assert.match(await refusal(standby.run()), /MovedAway|IdentityChanged/, step)
      standby.world.hook = null
      assert.deepEqual(standby.world.entry(), rescued)
    })
  }
})

// ---- an account that is already there, and names

test('an account this identity already has here is found before anything changes, and is never deleted', async () => {
  const older = { handle: 'river-old.standby.example', email: 'someone@example.test', password: 'long forgotten', active: false, signing: 'did:key:zOld', kem: 'did:key:zOldKem', blobs: [], repo: null }
  const place = standby => { standby.state.accounts[standby.did] = { did: standby.did, ...older, spaces: { [chatSpace(standby.did)]: { policy: homePolicy([]), records: { 'c/old': { collection: 'c', rkey: 'old', value: 'the only copy' } } } } } }
  await withStandby({}, async standby => {
    place(standby)
    const before = structuredClone(standby.state.accounts)
    assert.equal(await refusal(takeoverPlan(standby.ctx, standby.did)), 'AccountExists')
    // Also on a home that answers: an operator who looks early learns it early.
    standby.state.probe = { state: 'ok', attempts: 1 }
    assert.equal(await refusal(takeoverPlan(standby.ctx, standby.did)), 'AccountExists')
    standby.state.probe = { state: 'down', attempts: 3 }
    await assert.rejects(standby.run(), error => error.code === 'AccountExists' && !error.message.includes('someone@'))
    assert.equal(standby.state.ops.length, 1, 'the PLC entry was not touched')
    assert.equal(standby.store.get(standby.did).status, 'active')
    assert.equal(await refusal(standby.abort()), 'NotRunning')
    assert.deepEqual(standby.state.accounts, before)
  })
  // A run of an earlier version that failed on such an account: its state says "attempted", which proves nothing.
  await withStandby({}, async standby => {
    await standby.stopAt(STOPS['temp-key']())
    standby.store.update(standby.did, { takeover_state: JSON.stringify({ ...stateOf(standby), attempted: true }) })
    place(standby)
    const before = structuredClone(standby.state.accounts)
    assert.equal(await refusal(standby.run()), 'AccountExists')
    const result = await standby.abort()
    assert.deepEqual([result.account, result.signingKeyRestored], ['kept', true])
    assert.deepEqual(standby.state.accounts, before)
    assert.equal(standby.world.entry().verificationMethods.atproto, standby.state.keys.primary.did)
  })
})

test('files left from an older account stop the run with a clear message, and it can be undone', async () => {
  await withStandby({}, async standby => {
    standby.state.leftoverStores.push(standby.did)
    assert.equal(await refusal(standby.run()), 'LeftoverAccount')
    assert.deepEqual([(await standby.abort()).signingKeyRestored, standby.world.entry().services.atproto_pds.endpoint], [true, OLD_PDS])
    assert.deepEqual(standby.state.leftoverStores, [standby.did])
  })
})

test('the new handle always fits the home: 18 characters, then 13 with a suffix, then one from the identity', async () => {
  const suffix = did => did.slice(-4)
  for (const { old, expected, taken = () => [] } of [
    { old: 'a-very-long-name-that-goes-on.primary.example', expected: () => 'a-very-long-name-t' },
    { old: 'river.primary.example', expected: () => 'river' },
    { old: 'a-very-long-name-that-goes-on.primary.example', taken: () => ['a-very-long-name-t'], expected: did => `a-very-long-n-${suffix(did)}` },
    { old: 'exactly-seventeen-long.primary.example', expected: () => 'exactly-seventeen' },
    { old: 'jo.primary.example', expected: did => `jo-${suffix(did)}` },
    { old: 'river.primary.example', taken: did => ['river', `river-${suffix(did)}`], expected: did => `member-${did.slice(-11)}` },
    { old: null, expected: did => `member-${suffix(did)}` },
  ]) {
    await withStandby({ row: { handle: old } }, async standby => {
      const { did, state } = standby
      state.handles = taken(did).map(label => `${label}.standby.example`)
      const { handles } = await takeoverPlan(standby.ctx, did)
      const handle = `${expected(did)}.standby.example`
      await standby.run()
      assertTakenOver(assert, standby, { handle })
      assert(handles.includes(handle), `the plan names it: ${handles}`)
    })
  }
})

test('a refused member address is replaced by an invented one, whatever it looks like, and is never shown', async () => {
  const email = 'my-handle@example.test'
  await withStandby({ email }, async standby => {
    standby.state.emails = [email]
    assert.equal((await standby.run()).memberEmail, 'refused')
    assertTakenOver(assert, standby)
    assert(!standby.lines.join('\n').includes('example.test'))
  })
  // The answer to a successful creation was lost: the next run finds the account and still knows which address it has.
  await withStandby({ email }, async standby => {
    standby.world.hook = async ({ method }) => {
      if (method !== 'com.atproto.server.createAccount') return null
      standby.world.hook = null
      return null
    }
    const { fetch } = globalThis
    globalThis.fetch = async (url, init) => {
      const response = await fetch(url, init)
      if (String(url).endsWith('createAccount')) { globalThis.fetch = fetch; throw new TypeError('fetch failed') }
      return response
    }
    try { await assert.rejects(standby.run(), /fetch failed/) } finally { globalThis.fetch = fetch }
    assert.equal((await standby.run()).memberEmail, 'used')
    assertTakenOver(assert, standby)
  })
})

// ---- a password reset by the member

test('a password the member reset during an unfinished takeover is set again, and the operator is told', async () => {
  for (const step of ['account', 'public', 'identity', 'activated', 'restored']) {
    await withStandby({}, async standby => {
      await standby.stopAt(STOPS[step]())
      standby.world.account().password = 'chosen by the member'
      // The member is in the account and changes the profile where it is already back.
      const profile = standby.world.account().spaces[ownerSpace(standby.did)]?.records['com.opendatingprotocol.profile/self']
      if (profile) profile.value = { name: 'River, newer' }
      const result = await standby.run()
      assert.equal(result.passwordReset, true)
      assert.match(standby.lines.join('\n'), /password/)
      if (profile) {
        assert.equal(profile.value.name, 'River, newer')
        profile.value = profileRecords[0].value
      }
      assertTakenOver(assert, standby)
    })
  }
})

test('what the member wrote after a reset, before the profile was back, is not overwritten', async () => {
  await withStandby({}, async standby => {
    await standby.stopAt(asks('com.atproto.space.importRepo'))
    const account = standby.world.account()
    account.password = 'chosen by the member'
    account.spaces[ownerSpace(standby.did)].records['com.opendatingprotocol.profile/self'] = { collection: 'com.opendatingprotocol.profile', rkey: 'self', value: { name: 'River, newer' } }
    const { restored } = await standby.run()
    assert.deepEqual([restored.records, restored.kept, restored.removed], [2, 1, 0])
    assert.deepEqual(heldRecords(standby, ownerSpace(standby.did)).map(record => record.value), [profileRecords[1].value, { name: 'River, newer' }])
  })
})

test('a member who switched on mailed sign-in codes is named as the reason', async () => {
  await withStandby({}, async standby => {
    await standby.stopAt(STOPS.activated())
    standby.world.account().signInCode = true
    assert.equal(await refusal(standby.run()), 'SignInCodeNeeded')
    standby.world.account().signInCode = false
    await standby.run()
    assertTakenOver(assert, standby)
  })
})

// ---- the public repository

test('a public repository that cannot be restored stops the run before the identity moves; a flag goes on without it', async () => {
  await withStandby({}, async standby => {
    const { world } = standby
    world.hook = ({ method }) => (method === 'com.atproto.repo.importRepo' ? { status: 400, body: { error: 'InvalidRequest', message: 'Service is not accepting repo imports' } } : null)
    await assert.rejects(standby.run(), /public repository.*not accepting repo imports.*--skip-public-repo/s)
    assert.deepEqual([stateOf(standby).step, world.entry().services.atproto_pds.endpoint], ['account', OLD_PDS])
    const other = await standby.fork()
    try {
      assert.equal((await abortTakeover(other.ctx, other.did)).account, 'deleted')
      assert.equal(other.world.entry().verificationMethods.atproto, standby.state.keys.primary.did)
    } finally { await other.close() }
    const result = await standby.run({ skipPublicRepo: true })
    assert.deepEqual([result.restored.publicRepo, result.restored.publicRepoSkipped], [false, true])
    assert.equal(world.account().active, true)
  })
})

// ---- media files that are damaged, or that this home does not take

const OTHER_CID = `bafkrei${'a'.repeat(52)}`
const profileKey = 'com.opendatingprotocol.profile/self'
const withoutPhoto = [{ ...profileRecords[0], value: { name: 'River', about: 'Likes long walks' } }, profileRecords[1]]
const LEFT = [{ cid: pictureCid, mime: 'image/png', size: 19, records: [profileKey] }]
const snapshotOf = ({ store, did }) => `${store.dir(did)}.takeover`
// The same size and other bytes, or fewer bytes: what a bad disk and a power cut leave behind.
const DAMAGE = { changed: bytes => Buffer.concat([Buffer.from('X'), bytes.subarray(1)]), 'cut off': bytes => bytes.subarray(0, 5), empty: () => Buffer.alloc(0) }
const damage = (dir, how) => { const file = path.join(dir, 'blobs', pictureCid); fs.writeFileSync(file, DAMAGE[how](fs.readFileSync(file))) }

test('a damaged media file is found before anything outside changes, and is left behind only when it is named', async () => {
  for (const how of Object.keys(DAMAGE)) {
    await withStandby({}, async standby => {
      const { state, store, did, world } = standby
      damage(store.dir(did), how)
      for (const flags of [{}, { force: true, acceptOldCopy: true, skipChats: true, skipPublicRepo: true }]) {
        await assert.rejects(standby.run(flags), error => {
          assert.equal(error.code, 'MediaNotUsable', how)
          assert.match(error.message, /Nothing was changed outside this standby/)
          assert(error.message.includes(profileKey), 'the record is named')
          assert(error.message.includes(`run ${did} --skip-media ${pictureCid}`), error.message)
          assert(error.message.includes(`abort ${did}`))
          return true
        }, how)
      }
      assert.deepEqual([state.ops.length, world.account(), state.writes.length], [1, undefined, 0], how)
      // A file that is not in the copy is a mistake of the operator, and nothing happens.
      assert.equal(await refusal(standby.run({ skipMedia: [pictureCid, OTHER_CID] })), 'UnknownMedia')
      assert.equal(state.ops.length, 1)
      const { restored } = await standby.run({ skipMedia: [pictureCid] })
      assert.deepEqual([restored.blobs, restored.records, restored.skippedMedia], [0, 2, LEFT])
      const seen = assertTakenOver(assert, standby, { records: withoutPhoto, blobs: [] })
      assert.deepEqual(seen.restored.skippedMedia, LEFT, 'the app is told too')
      assert.match(standby.lines.join('\n'), new RegExp(`LEFT BEHIND.*${pictureCid}.*${profileKey}`))
    })
  }
})

test('after a run that was refused for a damaged file, abort makes the next check read everything again', async () => {
  await withStandby({}, async standby => {
    damage(standby.store.dir(standby.did), 'changed')
    assert.equal(await refusal(standby.run()), 'MediaNotUsable')
    const result = await standby.abort()
    assert.deepEqual([result.aborted, result.account], [true, 'none'])
    const row = standby.store.get(standby.did)
    assert.deepEqual([row.status, row.last_rev, copyOnDisk(standby)], ['active', null, 1])
  })
})

test('a takeover that is already stuck on a media file after the identity moved gets free, with and without an archive', async () => {
  for (const archives of [true, false]) {
    for (const trouble of ['damaged', 'too large', 'refused']) {
      const where = `${trouble}, archives ${archives}`
      await withStandby({ archives }, async standby => {
        const { state, world, did } = standby
        await standby.stopAt(asks('com.atproto.repo.uploadBlob'))
        if (trouble === 'damaged') damage(snapshotOf(standby), 'changed')
        if (trouble === 'too large') state.blobLimit = 10
        if (trouble === 'refused') world.hook = ({ method }) => (method === 'com.atproto.repo.uploadBlob' ? { status: 400, body: { error: 'InvalidRequest', message: 'no such picture here' } } : null)
        for (let tries = 0; tries < 2; tries += 1) {
          await assert.rejects(standby.run(), error => {
            assert.equal(error.code, 'MediaNotUsable', where)
            assert.match(error.message, /account is live at this home/)
            assert(error.message.includes(`run ${did} --skip-media ${pictureCid}`) && error.message.includes(profileKey), error.message)
            assert(!error.message.includes('abort'), 'it cannot be undone any more')
            return true
          }, where)
        }
        assert.equal(stateOf(standby).step, 'activated')
        const { restored } = await standby.run({ skipMedia: [pictureCid] })
        assert.deepEqual([restored.blobs, restored.skippedMedia], [0, LEFT], where)
        world.hook = null
        assertTakenOver(assert, standby, { records: withoutPhoto, blobs: [] })
      })
    }
  }
})

test('a file larger than this home takes is found before anything outside changes, and a higher limit is enough', async () => {
  await withStandby({}, async standby => {
    const { state } = standby
    state.blobLimit = 10
    await assert.rejects(standby.run(), error => error.code === 'MediaNotUsable' && /19 bytes.*takes at most 10 bytes/.test(error.message) && error.message.includes('PDS_BLOB_UPLOAD_LIMIT'))
    assert.equal(state.ops.length, 1)
    state.blobLimit = 19
    await standby.run()
    assertTakenOver(assert, standby)
  })
  // A home that does not say what it takes is not held back for that.
  await withStandby({}, async standby => {
    standby.world.hook = ({ method }) => (method === 'com.atproto.server.describeServer' ? { status: 501, body: { error: 'MethodNotImplemented' } } : null)
    await standby.run()
    assertTakenOver(assert, standby)
  })
})

test('a file named once stays left behind when the run stops later, and an answer that never came is only tried again', async () => {
  await withStandby({ archives: false }, async standby => {
    damage(standby.store.dir(standby.did), 'cut off')
    standby.world.hook = request => (request.method === 'com.atproto.space.putRecord' ? { status: 500, body: { error: 'InternalServerError' } } : null)
    await assert.rejects(standby.run({ skipMedia: [pictureCid] }), /HTTP 500/)
    standby.world.hook = null
    assert.deepEqual((await standby.run()).restored.skippedMedia, LEFT)
    assertTakenOver(assert, standby, { records: withoutPhoto, blobs: [] })
  })
  await withStandby({}, async standby => {
    await standby.stopAt(asks('com.atproto.repo.uploadBlob'))
    await standby.run()
    assertTakenOver(assert, standby)
  })
})

test('what is left of a record without one of its files', () => {
  const blob = cid => ({ $type: 'blob', ref: { $link: cid }, mimeType: 'image/png', size: 1 })
  const images = [{ image: blob('one'), kind: 'photo', alt: 'At the sea' }, { image: blob('two'), kind: 'avatar' }]
  const video = { video: blob('film'), poster: blob('poster'), durationMs: 5, captions: blob('words') }
  const value = { name: 'River', picture: blob('one'), pictureKind: 'photo', images, videos: [video] }
  const left = (...cids) => leaveMediaOut([{ collection: 'c', rkey: 'self', value }, { collection: 'c', rkey: 'other', value: { plain: [1, null, 'one'] } }], cids)
  assert.deepEqual(left().at(0).value, value)
  assert.deepEqual(left('one').at(0).value, { name: 'River', images: [images[1]], videos: [video] })
  assert.deepEqual(left('one', 'two').at(0).value, { name: 'River', videos: [video] }, 'no empty list stays')
  assert.deepEqual(left('words').at(0).value.videos, [{ video: video.video, poster: video.poster, durationMs: 5 }], 'a video can do without its captions')
  assert.deepEqual(left('poster').at(0).value.videos, undefined)
  assert.deepEqual(left('one').at(1).value, { plain: [1, null, 'one'] })
})

test('damaged records or chats stop the run before anything outside changes, and say what is possible', async () => {
  await withStandby({}, async standby => {
    fs.writeFileSync(path.join(standby.store.dir(standby.did), 'records.json'), '[]')
    await assert.rejects(standby.run({ skipMedia: [pictureCid] }), error => error.code === 'CopyDamaged' && /Nothing was changed outside this standby/.test(error.message) && error.message.includes(`abort ${standby.did}`))
    assert.equal(standby.state.ops.length, 1)
  })
  await withStandby({}, async standby => {
    fs.writeFileSync(path.join(standby.store.dir(standby.did), 'chats', 'records.json'), '[{"collection"')
    await assert.rejects(standby.run(), error => error.code === 'CopyDamaged' && /chat/.test(error.message) && error.message.includes(`run ${standby.did} --skip-chats`))
    assert.equal(standby.state.ops.length, 1)
    assert.equal((await standby.run({ skipChats: true })).chats.skipped, true)
    assertTakenOver(assert, standby, { chats: [] })
  })
  // chats that were copied and are gone from the disk: not the same as a member without chats
  await withStandby({}, async standby => {
    fs.rmSync(path.join(standby.store.dir(standby.did), 'chats'), { recursive: true })
    await assert.rejects(standby.run(), error => error.code === 'CopyDamaged' && /damaged or missing \(\d+ records were copied\)/.test(error.message) && error.message.includes('--skip-chats'))
    assert.equal(standby.state.ops.length, 1)
    assert.deepEqual((await standby.run({ skipChats: true })).chats, { restored: false, records: 0 })
    assertTakenOver(assert, standby, { chats: [] })
  })
})

// ---- the old home came back

test('before the identity moved, a resumed run looks at the old home again', async () => {
  for (const step of ['temp-key', 'account', 'public']) {
    await withStandby({}, async standby => {
      await standby.stopAt(STOPS[step]())
      const ops = standby.state.ops.length
      standby.state.probe = { state: 'answered', status: 502, attempts: 1 }
      await assert.rejects(standby.run(), error => error.code === 'PrimaryAlive' && /abort/.test(error.message))
      assert.equal(standby.state.ops.length, ops)
      await standby.run({ force: true })
      assertTakenOver(assert, standby)
    })
  }
})

test('after the identity moved, the old home does not matter any more', async () => {
  for (const step of ['identity', 'activated', 'restored']) {
    await withStandby({}, async standby => {
      await standby.stopAt(STOPS[step]())
      standby.state.probe = { state: 'ok', attempts: 1 }
      await standby.run()
      assertTakenOver(assert, standby)
    })
  }
})

// ---- the home's own limits

test('a home that limits the writes stops the run where it can go on, and a short limit is waited out', async () => {
  await withStandby({ archives: false }, async standby => {
    standby.state.limits = { points: 7, refill: 7, retryAfter: 3000 }
    await assert.rejects(standby.run(), error => error.code === 'RateLimited' && error.status === 429 && /ODP_PDS_RATE_LIMIT_BYPASS_KEY/.test(error.message))
    assert.equal(standby.store.get(standby.did).status, 'takeover-running')
    standby.state.limits = { points: 1, refill: 1000, retryAfter: 1 }
    await standby.run()
    assertTakenOver(assert, standby)
    assert.match(standby.lines.join('\n'), /waiting/)
  })
})

test('the bypass key goes to the own home with every request, to nobody else, and into no message', async () => {
  await withStandby({ archives: false }, async standby => {
    const { state, ctx } = standby
    state.limits = { points: 0, refill: 0, retryAfter: 3000 }
    ctx.config.pdsRateLimitBypassKey = state.bypassKey
    await standby.stopAt(asks('com.atproto.space.createSpace', 2))
    await standby.run({ skipChats: true })
    await standby.run()
    assertTakenOver(assert, standby)
    assert(state.requests.some(request => request.to === 'directory'))
    for (const { to, method, bypass } of state.requests) assert.equal(bypass, to === 'home' ? state.bypassKey : null, method)
    assert(!standby.lines.join('\n').includes(state.bypassKey))
    assert(!JSON.stringify(standby.store.get(standby.did)).includes(state.bypassKey))
  })
})
