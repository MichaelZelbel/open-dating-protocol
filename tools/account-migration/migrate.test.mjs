import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { activate, alphaToBeta, betaToAlpha, blobCid, buildConfig, convertAlphaContent, createAccount, deactivateSource, destinationPolicy, exportAccount, hostDid, importSpaces, parseSpaceUri, plan, planMove, refuseAlphaAddressesInContent, rotationKeyList, runAll, samePolicy, sameRecords, spaceKey, spaceUri, switchBack, switchIdentity, verify } from './lib.mjs'
import { did, PASSWORDS, startWorld } from './stand-in-home.mjs'

const base = { did, source: 'https://pds.old.test', dest: 'https://pds.new.test', exportDir: '/tmp/odp-export-test' }

test('a record compares equal whatever its key order', () => {
  assert.ok(sameRecords({ a: 1, b: { c: [1, 2], d: 'x' } }, { b: { d: 'x', c: [1, 2] }, a: 1 }))
  assert.ok(!sameRecords({ a: 1 }, { a: 2 }))
})

test('the policy of a Space that names apps is never copied by accident', () => {
  const source = { visibility: 'private', allowedApps: ['https://accounts.old.test/v1/apps/x/client-metadata.json'] }
  assert.throws(() => destinationPolicy(source, undefined), /--allowed-app/)
  assert.deepEqual(destinationPolicy(source, ['https://accounts.new.test/v1/apps/x/client-metadata.json']).allowedApps,
    ['https://accounts.new.test/v1/apps/x/client-metadata.json'])
  const closed = destinationPolicy({ ...source, publicRead: true }, [])
  assert.deepEqual(closed.allowedApps, [])
  assert.equal(closed.publicRead, false, 'an empty app list never keeps public reads on')
  assert.deepEqual(destinationPolicy({ visibility: 'private' }, undefined), { visibility: 'private' })
})

test('Space addresses must belong to the account', () => {
  assert.equal(parseSpaceUri(spaceUri(did, 'profile'), did).skey, 'profile')
  assert.throws(() => parseSpaceUri(spaceUri('did:plc:zzzzzzzzzzzzzzzzzzzzzzzz', 'profile'), did), /Not a Space/)
  assert.throws(() => parseSpaceUri('at://nope', did), /Not a Space/)
})

// The alpha-form converter: the only test that writes an alpha address, because the tool must read them.
test('an alpha-form address read from an alpha home is converted to the beta form, and back for an alpha source', () => {
  const alphaSpace = `at://${did}/space/com.opendatingprotocol.datingSpace/profile`
  const betaSpace = `at:space/${did}/com.opendatingprotocol.datingSpace/profile`
  assert.equal(alphaToBeta(alphaSpace), betaSpace)
  assert.equal(alphaToBeta(`${alphaSpace}/${did}/com.opendatingprotocol.profile/self`), `${betaSpace}/${did}/com.opendatingprotocol.profile/self`)
  assert.equal(betaToAlpha(betaSpace), alphaSpace)
  assert.equal(betaToAlpha(alphaToBeta(alphaSpace)), alphaSpace)
  assert.equal(alphaToBeta(betaSpace), betaSpace, 'a beta address is left as it is')
  assert.equal(alphaToBeta('at://alice.example.com/app.bsky.feed.post/3k'), 'at://alice.example.com/app.bsky.feed.post/3k', 'an address that is not a Space is left as it is')
  assert.equal(alphaToBeta(undefined), undefined)
  assert.deepEqual(parseSpaceUri(alphaSpace, did), { uri: betaSpace, type: 'com.opendatingprotocol.datingSpace', skey: 'profile' })
  assert.throws(() => parseSpaceUri(`at://did:plc:zzzzzzzzzzzzzzzzzzzzzzzz/space/com.opendatingprotocol.datingSpace/profile`, did), /Not a Space/)
  const config = buildConfig({ ...base, space: [alphaSpace], sourceAlpha: true }, {})
  assert.equal(config.spaces[0].uri, betaSpace)
  assert.equal(config.sourceAlpha, true)
  assert.equal(buildConfig(base, {}).sourceAlpha, false)
})

test('an alpha-form address inside a record is refused unless it is accepted', () => {
  const alphaSpace = `at://${did}/space/com.opendatingprotocol.datingSpace/profile`
  const betaSpace = `at:space/${did}/com.opendatingprotocol.datingSpace/profile`
  const records = { 'com.opendatingprotocol.listing': [{ uri: betaSpace + '/' + did + '/x/1', value: { profile: alphaSpace } }] }
  const space = { uri: betaSpace }
  assert.throws(() => refuseAlphaAddressesInContent(records, { sourceAlpha: true }, space), /alpha address inside their content/)
  refuseAlphaAddressesInContent(records, { sourceAlpha: true, acceptAlphaContent: true }, space)
  // A beta home cannot convert on the way, so there the advice is another one.
  assert.throws(() => refuseAlphaAddressesInContent(records, { sourceAlpha: false }, space), error => /alpha address inside their content/.test(error.message) && !/--convert-alpha-content/.test(error.message))
  refuseAlphaAddressesInContent(records, { sourceAlpha: false, acceptAlphaContent: true }, space)
  refuseAlphaAddressesInContent({ c: [{ uri: 'u', value: { profile: betaSpace } }] }, { sourceAlpha: true }, space)
})

test('Space folders are keyed by the Space address, not by position', () => {
  assert.equal(spaceKey(spaceUri(did, 'a')), spaceKey(spaceUri(did, 'a')))
  assert.notEqual(spaceKey(spaceUri(did, 'a')), spaceKey(spaceUri(did, 'b')))
})

test('the destination home is named by did:web', () => {
  assert.equal(hostDid('https://pds.cherishly.date'), 'did:web:pds.cherishly.date')
  assert.equal(hostDid('http://pds-b.odp.test:3000'), 'did:web:pds-b.odp.test%3A3000')
})

test('the configuration refuses insecure addresses and reads secrets only from the environment', () => {
  assert.throws(() => buildConfig({ ...base, source: 'http://pds.old.test' }, {}), /https/)
  assert.equal(buildConfig({ ...base, source: 'http://pds.old.test', allowInsecure: true }, {}).source, 'http://pds.old.test')
  assert.throws(() => buildConfig({ ...base, did: 'did:web:x' }, {}), /did:plc/)
  const config = buildConfig(base, { ODP_MIGRATE_SOURCE_PASSWORD: 'secret-value' })
  assert.equal(config.sourcePassword, 'secret-value')
  assert.equal(config.plcUrl, 'https://plc.directory')
  assert.equal(config.spaces[0].uri, `at:space/${did}/com.opendatingprotocol.datingSpace/profile`)
  assert.ok(!plan(config).includes('secret-value'))
})

test('deactivation refuses to turn off a source at the destination address', async () => {
  const config = buildConfig({ ...base, dest: base.source }, {})
  await assert.rejects(() => deactivateSource(config), /source and destination addresses must differ/)
})

test('--allowed-app none means a policy with no apps', () => {
  assert.deepEqual(buildConfig({ ...base, allowedApp: ['none'] }, {}).allowedApps, [])
  assert.equal(buildConfig(base, {}).allowedApps, undefined)
})

test('the rotation list keeps the person own key first and refuses more than five keys', () => {
  assert.deepEqual(rotationKeyList('did:key:me', ['did:key:new'], ['did:key:standby']), ['did:key:me', 'did:key:new', 'did:key:standby'])
  assert.deepEqual(rotationKeyList('did:key:me', ['did:key:me', 'did:key:new']), ['did:key:me', 'did:key:new'])
  assert.throws(() => rotationKeyList('did:key:me', ['a', 'b', 'c'], ['d', 'e']), /at most 5/)
})

test('--convert-alpha-content rewrites only a value that is exactly an alpha-form Space or Space-record address', () => {
  const space = `at://${did}/space/com.opendatingprotocol.datingSpace/profile`
  const record = `${space}/${did}/com.opendatingprotocol.profile/self`
  const converted = convertAlphaContent({
    profile: record, space, headline: `see ${space} for more`, nested: { list: [record, 'plain', 7, null, { ref: { $link: 'bafkreiam2xcni2wofxi3wvsbmtr7nvzjy6vkyfzyxhtgyeh4rqbvbwbvte' } }] },
    [record]: 'a key is never rewritten', public: `at://${did}/app.bsky.actor.profile/self`,
  })
  assert.equal(converted.profile, `at:space/${did}/com.opendatingprotocol.datingSpace/profile/${did}/com.opendatingprotocol.profile/self`)
  assert.equal(converted.space, `at:space/${did}/com.opendatingprotocol.datingSpace/profile`)
  assert.equal(converted.headline, `see ${space} for more`, 'text that merely contains an address is left alone')
  assert.equal(converted.nested.list[0], converted.profile)
  assert.deepEqual(converted.nested.list.slice(1), ['plain', 7, null, { ref: { $link: 'bafkreiam2xcni2wofxi3wvsbmtr7nvzjy6vkyfzyxhtgyeh4rqbvbwbvte' } }])
  assert.equal(converted[record], 'a key is never rewritten')
  assert.equal(converted.public, `at://${did}/app.bsky.actor.profile/self`, 'an address that is not a Space is left alone')
  // What cannot be converted still stops the export.
  assert.throws(() => refuseAlphaAddressesInContent({ c: [{ rkey: 'x', value: converted }] }, { sourceAlpha: true }, { uri: 'u' }), /alpha address inside their content/)
})

// ---- whole moves between two stand-in homes ------------------------------------------

const PROFILE = 'com.opendatingprotocol.profile'
const CHAT = 'com.opendatingprotocol.chat'
const MESSAGE = 'com.opendatingprotocol.chatMessage'
const PROFILE_SPACE = spaceUri(did, 'profile')
const CHATS = spaceUri(did, 'chats', 'com.opendatingprotocol.chatSpace')
const INTIMATE = spaceUri(did, `intimate-${'0a'.repeat(16)}`, 'com.opendatingprotocol.intimateSpace')
const DIARY = spaceUri(did, 'diary', 'com.example.fictionalSpace')
const app = (home, name) => `https://accounts.${home}.test/v1/apps/${name}/client-metadata.json`
const BACKUP = 'https://accounts.backup.test/v1/standby/client-metadata.json'
const shared = (...allowedApps) => ({ $type: 'com.atproto.memberspace.policy', publicRead: allowedApps.length > 0, publicWrite: false, allowedApps })
const APPS = [app('new', 'cherishly'), app('new', 'walks')]
const message = (n, text = `message ${n}`) => [MESSAGE, `3l${String(n).padStart(11, '0')}`, { $type: MESSAGE, chat: 'c1', mine: n % 2 === 0, text }]

/** River lives on the old home: a profile with a photo, shared with two apps and her backup home, and her chats when asked for. */
async function river(t, { chats = 0, source: options } = {}) {
  const world = await startWorld({ source: options })
  const exportDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'odp-move-')), 'export')
  t.after(async () => { await world.close(); fs.rmSync(path.dirname(exportDir), { recursive: true, force: true }) })
  const { source } = world
  source.makeSpace(PROFILE_SPACE, shared(app('old', 'cherishly'), app('old', 'walks'), BACKUP))
  const photo = source.addBlob(Buffer.from('a photo'))
  source.put(PROFILE_SPACE, PROFILE, 'self', { $type: PROFILE, displayName: 'Example: River', images: [{ image: photo }] })
  if (chats) {
    source.makeSpace(CHATS, shared(BACKUP))
    source.put(CHATS, CHAT, 'c1', { $type: CHAT, app: 'Cherishly', kind: 'date' })
    for (let n = 1; n < chats; n += 1) source.put(CHATS, ...message(n))
  }
  const lines = []
  const config = (given = {}, env = {}) => buildConfig({
    did, source: source.origin, dest: world.dest.origin, plcUrl: world.plcUrl, exportDir, handle: 'river.new.test', email: 'river@example.test',
    collection: [PROFILE, 'com.opendatingprotocol.listing', CHAT, MESSAGE], allowInsecure: true, log: line => lines.push(line), ...given,
  }, {
    ODP_MIGRATE_SOURCE_PASSWORD: PASSWORDS.source, ODP_MIGRATE_DEST_PASSWORD: PASSWORDS.dest, ODP_MIGRATE_INVITE_CODE: 'invite',
    ODP_MIGRATE_RECOVERY_KEY: 'ab'.repeat(32), ...env,
  })
  return { ...world, photo: photo.ref.$link, exportDir, lines, config }
}

// Finding 1: the app list belongs to one Space.
test('moving the profile and the chats together never lets an app of the profile read the chats', async t => {
  const { source, dest, config } = await river(t, { chats: 5 })
  const move = config({ space: [PROFILE_SPACE, CHATS], allowedApp: APPS })
  await runAll(move)
  assert.deepEqual(APPS.map(id => dest.readableBy(PROFILE_SPACE, id)), [true, true])
  assert.deepEqual([...APPS, BACKUP, app('old', 'cherishly')].filter(id => dest.readableBy(CHATS, id)), [], 'nobody but the member reads the chats')
  assert.deepEqual(dest.values(CHATS), source.values(CHATS))
})

// Finding 2: nothing is left behind silently.
test('the chats move with the profile by default, and the old home is switched off only then', async t => {
  const { source, dest, config } = await river(t, { chats: 230 })
  await runAll(config({ allowedApp: APPS }))
  assert.ok(dest.spaces.has(CHATS), 'the chat Space is on the new home')
  assert.deepEqual(dest.values(CHATS), source.values(CHATS))
  await deactivateSource(config({ allowedApp: APPS }))
  assert.equal(source.account.active, false)
})

test('a Space that would be left behind stops the move and is named', async t => {
  const { source, dest, config, homeNow } = await river(t, { chats: 3 })
  source.makeSpace(DIARY, shared())
  source.put(DIARY, 'com.example.fictionalnote', 'n1', { text: 'a page' })
  await assert.rejects(() => runAll(config({ allowedApp: APPS })), error => error.message.includes(DIARY) && !error.message.includes(CHATS))
  await assert.rejects(() => runAll(config({ space: [PROFILE_SPACE], allowedApp: APPS })), error => error.message.includes(DIARY) && error.message.includes(CHATS))
  assert.equal(homeNow(), source.origin, 'the identity did not move')
  assert.equal(dest.spaces.size, 0)
})

test('an edit at the old home after the export stops the identity switch, and later the deactivation', async t => {
  const { source, config, homeNow } = await river(t, { chats: 3 })
  await exportAccount(config({ allowedApp: APPS }))
  await createAccount(config({ allowedApp: APPS }))
  source.put(CHATS, ...message(50, 'written after the export'))
  await assert.rejects(() => switchIdentity(config({ allowedApp: APPS })), /export/)
  assert.equal(homeNow(), source.origin)
  await runAll(config({ allowedApp: APPS }))
  source.put(PROFILE_SPACE, PROFILE, 'self', { $type: PROFILE, displayName: 'Example: River, edited late' })
  await assert.rejects(() => deactivateSource(config({ allowedApp: APPS })), /export/)
  assert.equal(source.account.active, true)
})

// Finding 3: a repeat never destroys what was written at the new home.
test('run again after the member used the new home keeps everything written there', async t => {
  const { source, dest, config } = await river(t, { chats: 5 })
  const move = config({ space: [PROFILE_SPACE, CHATS], allowedApp: APPS })
  await runAll(move)
  dest.put(CHATS, ...message(60, 'written at the new home'))
  dest.put(PROFILE_SPACE, PROFILE, 'self', { $type: PROFILE, displayName: 'Example: River, at the new home' })
  const before = [dest.values(CHATS), dest.values(PROFILE_SPACE)]
  await runAll(move)
  assert.deepEqual([dest.values(CHATS), dest.values(PROFILE_SPACE)], before)
  await deactivateSource(move)
  assert.equal(source.account.active, false, 'an edit at the new home is no reason to keep the old one on')
})

// Finding 4: what can stop the move stops it before the identity moves.
test('a missing app list, a damaged file and an alpha address inside a record stop the move before the identity moves', async t => {
  for (const [name, prepare, given, expected] of [
    ['no --allowed-app', () => {}, {}, /--allowed-app/],
    ['a damaged file', ({ source, photo }) => { source.blobs.get(photo).bytes = Buffer.from('half a pho') }, { allowedApp: APPS }, /bafkrei/],
    ['an alpha address', ({ source }) => source.put(PROFILE_SPACE, 'com.opendatingprotocol.listing', '3lnk', { profile: `at://${did}/space/com.opendatingprotocol.datingSpace/profile/${did}/${PROFILE}/self` }), { allowedApp: APPS }, /alpha address/],
  ]) {
    await t.test(name, async t => {
      const world = await river(t)
      prepare(world)
      await assert.rejects(() => runAll(world.config(given)), expected)
      assert.equal(world.homeNow(), world.source.origin, 'the identity still points at the old home')
      assert.equal(world.dest.account, null, 'and the new home was not touched')
    })
  }
})

// Finding 5: the rate limits of a home (3000 requests in 5 minutes from one address, 1000 uploads a day, 5000 write points an hour).
test('a member with 6000 chat records and 100 media files moves inside the rate limits', async t => {
  const { source, dest, config } = await river(t, { chats: 6000 })
  assert.equal(source.spaces.get(CHATS).records.size, 6000)
  source.put(PROFILE_SPACE, PROFILE, 'album', { $type: PROFILE, images: Array.from({ length: 99 }, (_, n) => ({ image: source.addBlob(Buffer.from(`photo ${n}`)) })) })
  await runAll(config({ space: [PROFILE_SPACE, CHATS], allowedApp: APPS }))
  assert.ok(dest.requests.length < 1000 && source.requests.length < 1000, `${source.requests.length} requests to the old home, ${dest.requests.length} to the new one`)
  assert.deepEqual([dest.uploads, dest.points], [100, 0])
})

test('a rate limit ends in a clear stop, and the same command goes on where it stopped', async t => {
  const { source, dest, config } = await river(t)
  source.put(PROFILE_SPACE, PROFILE, 'album', { $type: PROFILE, images: Array.from({ length: 29 }, (_, n) => ({ image: source.addBlob(Buffer.from(`photo ${n}`)) })) })
  dest.limits.uploads = 12
  await assert.rejects(() => runAll(config({ allowedApp: APPS })), /limit[\s\S]*same command/i)
  dest.put(PROFILE_SPACE, PROFILE, 'self', { $type: PROFILE, displayName: 'Example: River, meanwhile' })
  dest.limits.uploads = 30
  await runAll(config({ allowedApp: APPS }))
  assert.equal(dest.uploads, 30, 'no file was sent twice')
  assert.equal(dest.values(PROFILE_SPACE)[`${PROFILE}/self`].displayName, 'Example: River, meanwhile', 'what she wrote in between is kept')
})

// ---- the same moves in more detail ---------------------------------------------------

const INTIMATE_PROFILE = 'com.opendatingprotocol.intimateProfile'
const TAGS = { $type: INTIMATE_PROFILE, tags: ['example-tag'], tagLabels: [{ id: 'example-tag', label: 'Example tag' }], show: false, visibility: 'matches', appIds: ['cherishly'] }
const managed = home => ({ $type: 'com.atproto.managedspace.policy', managingApp: `did:web:accounts.${home}.test#odp-intimate` })

test('an app is named for one Space, and what is not named for the chats never reaches them', () => {
  const lists = allowedApp => { const { allowedApps, spaceApps } = buildConfig({ ...base, allowedApp }, {}); return { allowedApps, spaceApps } }
  assert.deepEqual(lists(APPS), { allowedApps: APPS, spaceApps: {} })
  assert.deepEqual(lists([`profile=${APPS[0]}`, `profile=${APPS[1]}`, `chats=${BACKUP}`]), { allowedApps: undefined, spaceApps: { [PROFILE_SPACE]: APPS, [CHATS]: [BACKUP] } })
  assert.deepEqual(lists([`${CHATS}=none`, `com.example.fictionalSpace/diary=${APPS[0]}`]), { allowedApps: undefined, spaceApps: { [CHATS]: [], [DIARY]: [APPS[0]] } })
  assert.deepEqual(lists([`${APPS[0]}?a=b`]).allowedApps, [`${APPS[0]}?a=b`], 'an address with a query is still an address')
  assert.throws(() => lists(['none', APPS[0]]), /none alone/)
  assert.throws(() => lists(['http://accounts.new.test/client-metadata.json']), /https address/)
  assert.throws(() => lists(['cherishly']), /https address/)
  assert.throws(() => lists([`${spaceUri('did:plc:zzzzzzzzzzzzzzzzzzzzzzzz', 'profile')}=none`]), /Not a Space of/)
})

test('the policy of the chats and of the intimate tags at the new home', () => {
  const chats = { uri: CHATS, type: 'com.opendatingprotocol.chatSpace' }
  const tags = { uri: INTIMATE, type: 'com.opendatingprotocol.intimateSpace' }
  const closed = { ...shared(), publicRead: false }
  assert.deepEqual(destinationPolicy(shared(BACKUP), undefined, chats), closed, 'nobody by default, without an error')
  assert.deepEqual(destinationPolicy({ ...shared(), allowedApps: undefined, publicRead: true, publicWrite: true }, undefined, chats), closed, 'not even when any app could read them before')
  assert.deepEqual(destinationPolicy(shared(BACKUP), [BACKUP], chats), shared(BACKUP))
  assert.throws(() => destinationPolicy(shared(BACKUP), [APPS[0]], chats), /cannot read the chats at the old home/)
  assert.throws(() => destinationPolicy(shared(), [BACKUP], chats), /cannot read the chats at the old home/)
  assert.deepEqual(destinationPolicy(managed('old'), undefined, chats), { $type: 'com.atproto.personalspace.policy' })
  assert.deepEqual(destinationPolicy(managed('old'), undefined, tags), { $type: 'com.atproto.personalspace.policy' })
  assert.deepEqual(destinationPolicy(shared(APPS[0]), undefined, tags), { $type: 'com.atproto.personalspace.policy' })
  assert.throws(() => destinationPolicy(managed('old'), [APPS[0]], tags), /no app can be named/)
  assert.deepEqual(destinationPolicy(managed('old'), undefined, { uri: DIARY, type: 'com.example.fictionalSpace' }), { $type: 'com.atproto.personalspace.policy' }, 'no service of the old home goes on deciding who reads')
  assert.equal(destinationPolicy({ ...shared(), publicRead: true, allowedApps: undefined }, undefined, { type: 'com.opendatingprotocol.datingSpace' }).publicRead, false, 'a dating Space without a list is not left open to every app')
})

test('a policy that a home filled in with its defaults is the same policy', () => {
  const stored = { ...shared(...APPS), publishPolicy: false, publishMembers: false }
  assert.ok(samePolicy(shared(...APPS), stored))
  assert.ok(samePolicy(stored, shared(...[...APPS].reverse())), 'the order of the apps means nothing')
  assert.ok(!samePolicy(stored, { ...stored, publishMembers: true }))
  assert.ok(!samePolicy(shared(APPS[0]), stored))
  assert.ok(!samePolicy({ ...shared(), allowedApps: undefined }, shared()), 'no list lets every app in, an empty one none')
})

test('an app named without a Space is refused when it could mean two Spaces, or only the chats', async t => {
  const { source, dest, config } = await river(t, { chats: 3 })
  source.makeSpace(DIARY, shared(app('old', 'cherishly')))
  const space = ['profile', 'chats', DIARY]
  await assert.rejects(() => exportAccount(config({ space, allowedApp: APPS })), /belongs to one Space/)
  await assert.rejects(() => exportAccount(config({ space: ['chats'], leaveSpace: ['profile', DIARY], allowedApp: APPS })), /never names an app for chats/)
  await assert.rejects(() => exportAccount(config({ allowedApp: [...APPS, `${DIARY}=none`], leaveSpace: [DIARY] })), /not part of this move/)
  await assert.rejects(() => exportAccount(config({ space, allowedApp: [`profile=${APPS[0]}`, `chats=${APPS[1]}`, `${DIARY}=none`] })), /cannot read the chats at the old home/)
  await runAll(config({ space, allowedApp: [`profile=${APPS[0]}`, `${DIARY}=${APPS[1]}`] }))
  assert.deepEqual([PROFILE_SPACE, CHATS, DIARY].map(uri => APPS.map(id => dest.readableBy(uri, id))), [[true, false], [false, false], [false, true]])
})

test('the backup home reads the chats at the new home only when it is named for them', async t => {
  const { dest, config, lines, identity } = await river(t, { chats: 3 })
  identity.rotationKeys.push('did:key:zBackup')
  await planMove(config({ allowedApp: [...APPS, `chats=${BACKUP}`] }))
  assert.ok(lines.some(line => /WARNING: a backup home is named for the chats/.test(line)))
  lines.length = 0
  await runAll(config({ allowedApp: [...APPS, `chats=${BACKUP}`], keepRotationKey: ['did:key:zBackup'] }))
  assert.ok(!lines.some(line => /WARNING/.test(line)))
  assert.equal(dest.readableBy(CHATS, BACKUP), true)
  assert.deepEqual(APPS.filter(id => dest.readableBy(CHATS, id)), [])
  assert.ok(lines.some(line => line.includes(CHATS) && line.includes(`read by ${BACKUP}`)), 'and the run says so')
})

test('the plan asks the old home, names every Space, who reads it and what stays, and changes nothing', async t => {
  const { source, dest, config } = await river(t, { chats: 3 })
  source.makeSpace(INTIMATE, managed('old'))
  source.makeSpace(DIARY, shared())
  await assert.rejects(() => planMove(config({ allowedApp: APPS })), new RegExp(`--leave-space com.example.fictionalSpace/diary`))
  const text = await planMove(config({ allowedApp: APPS, leaveSpace: [DIARY] }))
  for (const expected of [`moves: ${PROFILE_SPACE}: at the new home read by ${APPS.join(' and ')}`, `moves: ${CHATS}: at the new home read by nobody but the account itself`, BACKUP, `moves: ${INTIMATE}`, `stays behind: ${DIARY}`]) assert.ok(text.includes(expected), expected)
  assert.match(await planMove({ ...config({ allowedApp: APPS }), sourcePassword: undefined }), /was not asked/)
  assert.equal(dest.requests.length, 0)
  assert.ok(source.requests.every(({ nsid }) => /createSession|listSpaces|getSpace/.test(nsid)))
})

test('the intimate tags move by default and arrive readable by their owner only', async t => {
  const { source, dest, config } = await river(t)
  source.makeSpace(INTIMATE, managed('old'))
  source.put(INTIMATE, INTIMATE_PROFILE, 'self', TAGS)
  await runAll(config({ allowedApp: APPS }))
  assert.deepEqual(dest.values(INTIMATE), source.values(INTIMATE))
  assert.deepEqual(dest.spaces.get(INTIMATE).policy, { $type: 'com.atproto.personalspace.policy' })
  // The app shares them again from the new home, in a fresh Space, and removes the moved one.
  const fresh = INTIMATE.replace(/0a0a$/, 'ffff')
  dest.makeSpace(fresh, managed('new'))
  dest.spaces.delete(INTIMATE)
  assert.deepEqual(await verify(config({ allowedApp: APPS })), [])
  dest.spaces.delete(fresh)
  assert.equal((await verify(config({ allowedApp: APPS }))).length, 1, 'gone without newer ones is a fault')
})

test('a Space left behind on purpose stays, and the rest can be switched off', async t => {
  const { source, dest, config } = await river(t, { chats: 3 })
  const foreign = 'at:space/did:plc:zzzzzzzzzzzzzzzzzzzzzzzz/com.example.fictionalSpace/shared'
  source.makeSpace(foreign, shared())
  await runAll(config({ allowedApp: APPS, leaveSpace: ['chats'] }))
  assert.equal(dest.spaces.has(CHATS), false)
  source.put(foreign, 'com.example.fictionalnote', 'n1', { text: 'in another account' })
  await assert.rejects(() => deactivateSource(config({ allowedApp: APPS })), new RegExp(foreign))
  await assert.rejects(() => exportAccount(config({ allowedApp: APPS, leaveSpace: ['chats'] })), /Space of another account: this tool cannot move them/)
  assert.throws(() => config({ space: ['chats'], leaveSpace: ['chats'] }), /--space and with --leave-space/)
  await deactivateSource(config({ allowedApp: APPS, leaveSpace: [foreign] }))
  assert.equal(source.account.active, false, 'the chats stay left from the export on')
})

test('a new Space, a deleted Space and a changed policy at the old home are differences too', async t => {
  for (const [name, change, expected] of [
    ['new', source => source.makeSpace(INTIMATE, managed('old')), /intimate-\w+ is not in the export/],
    ['deleted', source => source.spaces.delete(CHATS), /chats is gone/],
    ['policy', source => { source.spaces.get(PROFILE_SPACE).policy.allowedApps.pop() }, /profile has another policy/],
    ['public', source => source.putPublic('app.example.thing/2', { text: 'late' }), /public repository was written to/],
  ]) {
    await t.test(name, async t => {
      const { source, config, homeNow } = await river(t, { chats: 3 })
      const move = config({ allowedApp: APPS })
      await exportAccount(move)
      await createAccount(move)
      change(source)
      await assert.rejects(() => switchIdentity(move), expected)
      assert.equal(homeNow(), source.origin)
    })
  }
})

test('writing while the export runs stops it, and a failed export leaves the earlier one usable', async t => {
  const { source, config, exportDir } = await river(t, { chats: 3 })
  const move = config({ allowedApp: APPS })
  await exportAccount(move)
  const before = fs.readFileSync(path.join(exportDir, 'manifest.json'), 'utf8')
  source.beforeRequest = nsid => { if (nsid.endsWith('space.listBlobs')) { source.beforeRequest = undefined; source.put(CHATS, ...message(70)) } }
  await assert.rejects(() => exportAccount(move), /was used while it was exported/)
  assert.equal(fs.readFileSync(path.join(exportDir, 'manifest.json'), 'utf8'), before)
  assert.equal(fs.existsSync(path.join(exportDir, 'unfinished')), false)
})

test('an export damaged on disk, or one that the new home did not get, stops the identity switch', async t => {
  const { source, config, exportDir, homeNow, photo } = await river(t)
  const move = config({ allowedApp: APPS })
  await exportAccount(move)
  await assert.rejects(() => switchIdentity({ ...move }), /AuthenticationRequired/, 'there is no account to switch to')
  await createAccount(move)
  const file = path.join(exportDir, 'spaces', spaceKey(PROFILE_SPACE), 'blobs', photo)
  const bytes = fs.readFileSync(file)
  fs.writeFileSync(file, bytes.subarray(1))
  await assert.rejects(() => switchIdentity(move), /is damaged/)
  fs.writeFileSync(file, bytes)
  source.putPublic('app.example.thing/2', { text: 'late' })
  await exportAccount(move)
  await assert.rejects(() => switchIdentity(move), /run create-account first/)
  assert.equal(homeNow(), source.origin)
  await createAccount(move)
  await switchIdentity(move)
  assert.notEqual(homeNow(), source.origin)
})

test('a home that is gone is left only when the operator says it is gone', async t => {
  const { source, dest, config, homeNow } = await river(t, { chats: 3 })
  const move = given => config({ allowedApp: APPS, ...given })
  await exportAccount(move())
  await createAccount(move())
  await new Promise(resolve => { source.server.close(resolve); source.server.closeAllConnections() })
  await assert.rejects(() => switchIdentity(move()), /--source-gone/)
  assert.equal(homeNow(), source.origin)
  await switchIdentity(move({ sourceGone: true }))
  await activate(move())
  await importSpaces(move())
  assert.deepEqual(await verify(move()), [])
  assert.deepEqual(dest.values(CHATS), source.values(CHATS))
})

test('--source-gone does not hide a home that answers with an error', async t => {
  const { source, config, homeNow } = await river(t)
  await exportAccount(config({ allowedApp: APPS }))
  await createAccount(config({ allowedApp: APPS }))
  source.options.missing = ['com.atproto.space.listSpaces']
  await assert.rejects(() => switchIdentity(config({ allowedApp: APPS, sourceGone: true })), /listSpaces/)
  assert.equal(homeNow(), source.origin)
})

test('a dead home behind a web server that still answers is gone as well, when the operator says so', async t => {
  const page = status => ({ status, bytes: Buffer.from('<html>nobody is here</html>'), mime: 'text/html' })
  const json = (status, body) => ({ status, bytes: Buffer.from(JSON.stringify(body)), mime: 'application/json' })
  const { source, dest, config, homeNow } = await river(t, { chats: 3 })
  const move = given => config({ allowedApp: APPS, ...given })
  await exportAccount(move())
  await createAccount(move())
  // The home itself says something is wrong: it is there, and no flag hides that.
  for (const [front, expected] of [[json(500, { error: 'InternalServerError' }), /HTTP 500/], [json(401, { error: 'AuthenticationRequired' }), /HTTP 401/], [json(503, { error: 'ServiceUnavailable', message: 'busy' }), /HTTP 503/], [page(429), /rate limit/]]) {
    source.front = front
    for (const sourceGone of [false, true]) await assert.rejects(() => switchIdentity(move({ sourceGone })), error => expected.test(error.message) && !error.message.includes('--source-gone'))
  }
  for (const front of [page(502), page(503), page(504), json(502, { message: 'no upstream' }), page(200), page(404), page(500)]) {
    source.front = front
    await assert.rejects(() => switchIdentity(move()), new RegExp(`does not answer[^]*HTTP ${front.status}[^]*was not moved[^]*switch-identity --source-gone`))
  }
  assert.equal(homeNow(), source.origin)
  await switchIdentity(move({ sourceGone: true }))
  assert.equal(homeNow(), dest.origin)
})

test('when the old home dies after the identity moved, the same command finishes the move', async t => {
  for (const dead of ['switched off', 'behind a web server']) {
    const { source, dest, config, homeNow, lines } = await river(t, { chats: 3 })
    const move = config({ allowedApp: APPS })
    await exportAccount(move)
    await createAccount(move)
    if (dead === 'switched off') await new Promise(resolve => { source.server.close(resolve); source.server.closeAllConnections() })
    else source.front = { status: 502, bytes: Buffer.from('Bad Gateway'), mime: 'text/plain' }
    // Before the identity moved, the old home is needed, and the message says what is left to do.
    await assert.rejects(() => runAll(move), /does not answer[^]*Nothing was changed[^]*switch-identity --source-gone/)
    assert.equal(homeNow(), source.origin)
    await switchIdentity({ ...move, sourceGone: true })
    await runAll(move)
    assert.deepEqual([dest.values(CHATS), dest.values(PROFILE_SPACE)], [source.values(CHATS), source.values(PROFILE_SPACE)])
    assert.equal(dest.account.active, true)
    assert.ok(lines.some(line => /goes on with activate/.test(line)))
  }
})

test('a file larger than the new home takes stops the move before the identity moves', async t => {
  const { source, dest, config, homeNow, photo } = await river(t)
  const move = config({ allowedApp: APPS })
  dest.limits.blob = 6
  await assert.rejects(() => runAll(move), error => [photo, 'profile', 'at most 6 bytes', '7 bytes', 'was not moved', 'PDS_BLOB_UPLOAD_LIMIT', 'same command'].every(text => error.message.includes(text)))
  assert.deepEqual([homeNow(), dest.account.active, dest.spaces.size], [source.origin, false, 0])
  dest.limits.blob = 7
  await exportAccount(move)
  await createAccount(move)
  await switchIdentity(move)
  // The limit went down in between. The message names both ways on.
  dest.limits.blob = 6
  await assert.rejects(() => runAll(move), error => [photo, 'PDS_BLOB_UPLOAD_LIMIT', 'same command', 'switch-back'].every(text => error.message.includes(text)))
  dest.limits.blob = 7
  await runAll(move)
  assert.deepEqual(dest.values(PROFILE_SPACE), source.values(PROFILE_SPACE))
})

test('only a key that the identity has can be kept', async t => {
  const { source, config, homeNow, identity } = await river(t)
  identity.rotationKeys.push('did:key:zBackup')
  const before = structuredClone(identity)
  await assert.rejects(() => runAll(config({ allowedApp: APPS, keepRotationKey: ['did:key:zBackup', 'did:key:zBackupp'] })), error => /zBackupp\b/.test(error.message) && /was not moved/.test(error.message))
  assert.deepEqual([homeNow(), identity], [source.origin, before])
  const move = config({ allowedApp: APPS, keepRotationKey: ['did:key:zBackup'] })
  await runAll(move)
  assert.deepEqual(identity.rotationKeys, ['did:key:zMine', 'did:key:zdestRotation', 'did:key:zBackup'])
  await runAll(move)
})

test('importing again needs the flag, and the flag destroys exactly the Space it names', async t => {
  const { source, dest, config, lines } = await river(t, { chats: 5 })
  const move = given => config({ allowedApp: APPS, ...given })
  await runAll(move())
  dest.put(CHATS, ...message(60, 'at the new home'))
  dest.remove(CHATS, ...message(1).slice(0, 2))
  dest.put(PROFILE_SPACE, PROFILE, 'self', { $type: PROFILE, displayName: 'Example: River, at the new home' })
  source.put(CHATS, ...message(61, 'late at the old home'))
  await exportAccount(move())
  const before = [dest.values(CHATS), dest.values(PROFILE_SPACE)]
  await assert.rejects(() => importSpaces(move()), /2 record\(s\) were written or deleted there[\s\S]*destroy[\s\S]*--overwrite-destination chats/)
  assert.deepEqual([dest.values(CHATS), dest.values(PROFILE_SPACE)], before)
  await assert.rejects(() => importSpaces(move({ space: ['profile'], overwriteDestination: ['chats'] })), /not part of this import/)
  await importSpaces(move({ overwriteDestination: ['chats'] }))
  assert.deepEqual(dest.values(CHATS), source.values(CHATS))
  assert.deepEqual(dest.values(PROFILE_SPACE), before[1], 'the other Space keeps what was written')
  assert.ok(lines.some(line => /overwriting .*chats at the new home as asked: 3 record/.test(line)))
})

test('a newer export replaces an import that nobody used, without a flag', async t => {
  const { source, dest, config } = await river(t, { chats: 5 })
  const move = config({ allowedApp: APPS })
  await runAll(move)
  source.put(CHATS, ...message(61, 'late at the old home'))
  source.putPublic('app.example.thing/2', { text: 'late' })
  await assert.rejects(() => deactivateSource(move), /never got/)
  await runAll(move)
  assert.deepEqual(dest.values(CHATS), source.values(CHATS))
  assert.equal(dest.public.records.size, 2)
  await deactivateSource(move)
  assert.equal(source.account.active, false)
})

test('a Space that was deleted at the new home does not come back by itself', async t => {
  const { source, dest, config } = await river(t, { chats: 5 })
  const move = given => config({ allowedApp: APPS, ...given })
  await runAll(move())
  dest.spaces.delete(CHATS)
  source.put(CHATS, ...message(61, 'late at the old home'))
  await exportAccount(move())
  await assert.rejects(() => importSpaces(move()), /was deleted at the new home[\s\S]*--leave-space chats[\s\S]*--overwrite-destination chats/)
  assert.equal(dest.spaces.has(CHATS), false)
  await importSpaces(move({ leaveSpace: ['chats'] }))
  assert.deepEqual(await verify(move({ leaveSpace: ['chats'] })), [])
  await importSpaces(move({ overwriteDestination: ['chats'] }))
  assert.deepEqual(dest.values(CHATS), source.values(CHATS))
})

test('a lost progress record costs nothing that was written at the new home', async t => {
  const { dest, config, exportDir } = await river(t, { chats: 5 })
  const move = config({ allowedApp: APPS })
  await runAll(move)
  dest.put(CHATS, ...message(60, 'at the new home'))
  dest.put(CHATS, ...message(2, 'changed there'))
  const before = dest.values(CHATS)
  fs.rmSync(path.join(exportDir, 'migration-state.json'))
  await assert.rejects(() => createAccount(move), /already in use at the new home/)
  await importSpaces(move)
  assert.deepEqual(dest.values(CHATS), before)
})

test('verify tells a missing record from one that was changed or deleted at the new home', async t => {
  const { dest, config, lines } = await river(t, { chats: 5 })
  const move = config({ allowedApp: APPS })
  await runAll(move)
  lines.length = 0
  dest.put(CHATS, ...message(1, 'changed there'))
  dest.remove(CHATS, ...message(2).slice(0, 2))
  assert.deepEqual(await verify(move), [])
  assert.ok(lines.some(line => line.startsWith('note') && line.includes('2 record(s) changed or deleted, 0 new')), lines.join('\n'))
  dest.spaces.get(CHATS).records.delete(message(3).slice(0, 2).join('/'))
  dest.spaces.get(CHATS).records.get(message(4).slice(0, 2).join('/')).value = { broken: true }
  const problems = await verify(move)
  assert.equal(problems.length, 2)
  assert.match(problems.join('\n'), /is missing at the new home, and nobody deleted it[\s\S]*differs from the export, and nobody changed it/)
  await assert.rejects(() => deactivateSource(move), /Run verify first/)
})

test('an account from an earlier time at the new home never goes live again with what it held', async t => {
  for (const active of [false, true]) {
    const { source, dest, config, homeNow } = await river(t, { chats: 3 })
    const move = config({ allowedApp: APPS })
    dest.account = { password: PASSWORDS.dest, active: true }
    dest.makeSpace(INTIMATE, managed('new'))
    dest.put(INTIMATE, INTIMATE_PROFILE, 'self', TAGS)
    dest.makeSpace(CHATS, shared(BACKUP))
    dest.account.active = active
    const before = [dest.values(INTIMATE), dest.public.rev]
    await assert.rejects(() => runAll(move), error => error.message.includes(INTIMATE) && error.message.includes(CHATS) && /earlier time/.test(error.message))
    assert.equal(homeNow(), source.origin)
    assert.deepEqual([dest.values(INTIMATE), dest.public.rev, dest.account.active], [...before, active])
    await assert.rejects(() => runAll({ ...move, destPassword: 'another' }), /not its password/)
    // The operator of that home deletes the old account; the same command then goes through.
    dest.account = null
    dest.spaces.clear()
    await runAll(move)
    assert.deepEqual(dest.values(CHATS), source.values(CHATS))
  }
})

test('an export folder belongs to one move', async t => {
  const { source, dest, config, exportDir } = await river(t, { chats: 3 })
  await runAll(config({ allowedApp: APPS }))
  // Moving on to a third home with the same folder would take the Spaces for imported there.
  const onward = config({ allowedApp: APPS, source: dest.origin, dest: 'http://127.0.0.1:1' })
  const manifest = fs.readFileSync(path.join(exportDir, 'manifest.json'), 'utf8')
  await assert.rejects(() => exportAccount({ ...onward, sourcePassword: PASSWORDS.dest }), /another move[\s\S]*another --export-dir/)
  assert.equal(fs.readFileSync(path.join(exportDir, 'manifest.json'), 'utf8'), manifest)
  fs.rmSync(path.join(exportDir, 'migration-state.json'))
  const other = config({ allowedApp: APPS, did: did.replace('abc', 'zzz') })
  await assert.rejects(() => importSpaces(other), /export of another account/)
  assert.equal(source.account.active, true)
})

test('sharing changed by the member at the new home is not a fault of the move', async t => {
  const { source, dest, config, lines } = await river(t, { chats: 3 })
  const move = config({ allowedApp: APPS })
  await runAll(move)
  // The app sets a backup up again and takes one app out of the profile.
  dest.spaces.get(CHATS).policy = { ...dest.spaces.get(CHATS).policy, publicRead: true, allowedApps: [BACKUP] }
  dest.spaces.get(PROFILE_SPACE).policy.allowedApps = [APPS[0]]
  assert.deepEqual(await verify(move), [])
  assert.ok(lines.some(line => line.startsWith('note the policy of') && line.includes(`It is now read by ${BACKUP}`)))
  await deactivateSource(move)
  assert.equal(source.account.active, false)
})

test('verify fails when an app can read more than this move decided', async t => {
  const { dest, config } = await river(t, { chats: 3 })
  const move = config({ allowedApp: APPS })
  await exportAccount(move)
  await createAccount(move)
  await switchIdentity(move)
  await activate(move)
  dest.makeSpace(CHATS, shared(APPS[0]))
  await assert.rejects(() => importSpaces(move), /does not match the migration policy/)
  assert.deepEqual(dest.values(CHATS), {}, 'and no chat went into a Space that an app reads')
  assert.match((await verify(move)).join('\n'), new RegExp(`expected policy \\(it is read by ${APPS[0]}`))
})

test('an empty Space and the files of the public repository move as well', async t => {
  const { source, dest, config } = await river(t)
  source.makeSpace(CHATS, shared(BACKUP))
  const avatar = source.addBlob(Buffer.from('an avatar'))
  source.putPublic('app.bsky.actor.profile/self', { avatar })
  const gone = blobCid(Buffer.from('never stored'))
  source.putPublic('app.example.thing/3', { file: { $type: 'blob', ref: { $link: gone } } })
  await runAll(config({ allowedApp: APPS }))
  assert.deepEqual(dest.values(CHATS), {})
  assert.ok(dest.blobs.has(avatar.ref.$link))
  await deactivateSource(config({ allowedApp: APPS }))
  assert.equal(source.account.active, false)
})

test('the public repository of a used account is not imported over', async t => {
  const { source, dest, config } = await river(t)
  const move = given => config({ allowedApp: APPS, ...given })
  await runAll(move())
  dest.putPublic('app.example.thing/9', { text: 'at the new home' })
  source.putPublic('app.example.thing/2', { text: 'late' })
  await assert.rejects(() => runAll(move()), /--leave-space public; --overwrite-destination public/)
  assert.ok(dest.public.records.has('app.example.thing/9'))
  await runAll(move({ leaveSpace: ['public'] }))
  assert.ok(dest.public.records.has('app.example.thing/9'))
  await deactivateSource(move())
  assert.equal(source.account.active, false)
})

test('the bypass key goes to the new home only and never into a message', async t => {
  const KEY = 'example-bypass-key'
  const { source, dest, config, lines, exportDir } = await river(t)
  const file = `${exportDir}.pds.env`
  fs.writeFileSync(file, `PDS_HOSTNAME=pds.new.test\nPDS_RATE_LIMIT_BYPASS_KEY=${KEY}\nPDS_PORT=3000\n`)
  dest.limits = { ...dest.limits, uploads: 0, bypassKey: KEY }
  await assert.rejects(() => runAll(config({ allowedApp: APPS })), error => /rate limit/.test(error.message))
  await runAll(config({ allowedApp: APPS }, { ODP_MIGRATE_DEST_BYPASS_KEY_FILE: file }))
  assert.equal(config({}, { ODP_MIGRATE_DEST_BYPASS_KEY: KEY }).destBypassKey, KEY)
  assert.ok(source.requests.every(({ headers }) => !('x-ratelimit-bypass' in headers)))
  assert.ok(dest.requests.some(({ headers }) => headers['x-ratelimit-bypass'] === KEY))
  const kept = fs.readdirSync(exportDir, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => fs.readFileSync(path.join(item.parentPath, item.name), 'latin1'))
  assert.ok(![...lines, ...kept].some(text => text.includes(KEY)))
  assert.throws(() => config({}, { ODP_MIGRATE_DEST_BYPASS_KEY: `${KEY}\nmore` }), error => !error.message.includes(KEY))
})

test('an alpha home: its Spaces are found, moved in the beta form and compared before it is switched off', async t => {
  const { source, dest, config } = await river(t, { chats: 230, source: { alpha: true } })
  source.makeSpace(INTIMATE, managed('old'))
  source.put(INTIMATE, INTIMATE_PROFILE, 'self', TAGS)
  source.put(PROFILE_SPACE, 'com.opendatingprotocol.listing', '3lnk', { profile: betaToAlpha(`${PROFILE_SPACE}/${did}/${PROFILE}/self`) })
  const move = given => config({ allowedApp: APPS, sourceAlpha: true, ...given })
  await assert.rejects(() => exportAccount(move()), /--convert-alpha-content/)
  await runAll(move({ convertAlphaContent: true }))
  assert.equal(dest.values(PROFILE_SPACE)['com.opendatingprotocol.listing/3lnk'].profile, `${PROFILE_SPACE}/${did}/${PROFILE}/self`)
  assert.deepEqual([dest.values(CHATS), dest.values(INTIMATE)], [source.values(CHATS), source.values(INTIMATE)])
  assert.deepEqual([...APPS, BACKUP].filter(id => dest.readableBy(CHATS, id)), [])
  source.put(CHATS, ...message(300, 'late at the old home'))
  await assert.rejects(() => deactivateSource(move({ convertAlphaContent: true })), /never got/)
  dest.put(CHATS, ...message(4, 'changed at the new home'))
  await runAll(move({ convertAlphaContent: true }))
  assert.deepEqual(dest.values(CHATS), { ...source.values(CHATS), [message(4).slice(0, 2).join('/')]: message(4, 'changed at the new home')[2] })
  await deactivateSource(move({ convertAlphaContent: true }))
  assert.equal(source.account.active, false)
  assert.throws(() => config({ convertAlphaContent: true }), /only with --source-alpha/)
})

test('an early alpha that cannot list Spaces moves only what is named', async t => {
  const { source, dest, config, lines } = await river(t, { chats: 5, source: { alpha: true, missing: ['com.atproto.space.listSpaces'] } })
  const move = given => config({ allowedApp: APPS, sourceAlpha: true, ...given })
  await assert.rejects(() => runAll(move()), /Name every Space to move with --space/)
  await assert.rejects(() => runAll(move({ space: ['profile'] })), new RegExp(`${CHATS}[\\s\\S]*--leave-space chats`), 'the usual ones are still looked for')
  await runAll(move({ space: ['profile', 'chats'] }))
  assert.deepEqual(dest.values(CHATS), source.values(CHATS))
  assert.ok(lines.some(line => /WARNING: this alpha home cannot list/.test(line)))
  source.put(CHATS, ...message(9))
  await assert.rejects(() => deactivateSource(move({ space: ['profile', 'chats'] })), /chats was written to/)
})

test('an alpha home and the write limit: the same command goes on, and what the account wrote in between stays', async t => {
  const { source, dest, config } = await river(t, { chats: 41, source: { alpha: true } })
  source.put(PROFILE_SPACE, PROFILE, 'album', { $type: PROFILE, images: [{ image: source.addBlob(Buffer.from('another photo')) }] })
  const move = given => config({ allowedApp: APPS, sourceAlpha: true, ...given })
  dest.limits.points = 50
  await assert.rejects(() => runAll(move()), /Run the same command again/)
  const [, key] = message(3)
  assert.ok(dest.values(CHATS)[`${MESSAGE}/${key}`], 'some messages are over already')
  dest.put(CHATS, ...message(3, 'changed in between'))
  dest.put(CHATS, ...message(80, 'new in between'))
  dest.limits.points = 1000
  dest.points = 0
  await runAll(move())
  assert.equal(dest.points, 2 * (43 - 25), 'nothing was written twice')
  const expected = { ...source.values(CHATS), [`${MESSAGE}/${key}`]: message(3, 'changed in between')[2], [message(80).slice(0, 2).join('/')]: message(80, 'new in between')[2] }
  assert.deepEqual(dest.values(CHATS), expected)
  assert.deepEqual(await verify(move()), [])
})

test('an unfinished import of an earlier export is not taken for the account own writing', async t => {
  const { source, dest, config } = await river(t, { chats: 41, source: { alpha: true } })
  const move = given => config({ allowedApp: APPS, sourceAlpha: true, ...given })
  dest.limits.points = 50
  await assert.rejects(() => runAll(move()), /rate limit/)
  source.put(CHATS, ...message(3, 'edited at the old home'))
  dest.limits.points = 1000
  await assert.rejects(() => runAll(move()), /cannot tell[\s\S]*--overwrite-destination chats/)
  await runAll(move({ overwriteDestination: ['chats'] }))
  assert.deepEqual(dest.values(CHATS), source.values(CHATS))
})

test('a member list stops the move of a Space until its loss is accepted', async t => {
  for (const alpha of [false, true]) {
    const { source, dest, config } = await river(t, { source: { alpha } })
    source.spaces.get(PROFILE_SPACE).members.push({ did: 'did:plc:zzzzzzzzzzzzzzzzzzzzzzzz' })
    await assert.rejects(() => runAll(config({ allowedApp: APPS, sourceAlpha: alpha })), /--accept-state-loss/)
    assert.equal(dest.account, null)
    await runAll(config({ allowedApp: APPS, sourceAlpha: alpha, acceptStateLoss: true }))
  }
})

test('somebody admitted after the export stops the switch and the deactivation, unless that loss was accepted', async t => {
  for (const alpha of [false, true]) {
    const { source, config, homeNow } = await river(t, { source: { alpha } })
    const move = given => config({ allowedApp: APPS, sourceAlpha: alpha, ...given })
    const { members } = source.spaces.get(PROFILE_SPACE)
    await exportAccount(move())
    await createAccount(move())
    members.push({ did: 'did:plc:zzzzzzzzzzzzzzzzzzzzzzzz' })
    await assert.rejects(() => switchIdentity(move()), /--accept-state-loss/)
    assert.equal(homeNow(), source.origin)
    members.pop()
    await runAll(move())
    members.push({ did: 'did:plc:zzzzzzzzzzzzzzzzzzzzzzzz' })
    await assert.rejects(() => deactivateSource(move()), /--accept-state-loss/)
    assert.equal(source.account.active, true)
    // Accepted once, at the export, it is accepted for the rest of this move.
    await exportAccount(move({ acceptStateLoss: true }))
    await deactivateSource(move())
    assert.equal(source.account.active, false)
  }
})

test('a write at the new home right before the import is noticed, and stays', async t => {
  const { dest, config } = await river(t, { chats: 3 })
  // The first look finds the new Space empty; the write comes before the second one, right before the import.
  let looks = 0
  dest.beforeRequest = nsid => { if (nsid.endsWith('space.getLatestCommit') && dest.spaces.has(CHATS) && (looks += 1) === 2) dest.put(CHATS, ...message(80, 'just now')) }
  await assert.rejects(() => runAll(config({ allowedApp: APPS })), /was written to at the new home while this was running/)
  assert.deepEqual(Object.values(dest.values(CHATS)).map(value => value.text), ['just now'])
  await assert.rejects(() => runAll(config({ allowedApp: APPS })), /was used at the new home: 1 record/)
  assert.deepEqual(Object.values(dest.values(CHATS)).map(value => value.text), ['just now'])
})

test('an export that was interrupted while it took the place of an earlier one is finished by the next command', async t => {
  for (const done of [0, 1, 2]) {
    const { source, dest, config, exportDir } = await river(t, { chats: 3 })
    const move = config({ allowedApp: APPS })
    await exportAccount(move)
    source.put(CHATS, ...message(90, 'in the newer export'))
    const newer = `${exportDir}-newer`
    await exportAccount({ ...move, exportDir: newer, statePath: path.join(newer, 'migration-state.json') })
    // The machine stopped after `done` of the three parts: the rest of the newer export still lies in `ready`.
    fs.mkdirSync(path.join(exportDir, 'ready'))
    for (const [index, name] of ['repo.car', 'spaces', 'manifest.json'].entries()) {
      const place = path.join(exportDir, index < done ? '' : 'ready', name)
      fs.rmSync(place, { recursive: true, force: true })
      fs.cpSync(path.join(newer, name), place, { recursive: true })
    }
    await createAccount(move)
    assert.equal(fs.existsSync(path.join(exportDir, 'ready')), false)
    await switchIdentity(move)
    await activate(move)
    await importSpaces(move)
    assert.deepEqual(await verify(move), [])
    assert.deepEqual(dest.values(CHATS), source.values(CHATS))
  }
})

test('switch-back gives the identity its old entry, also after the old account was switched off or the new home is gone', async t => {
  for (const newHome of ['fails before the import', 'gone', 'in use, and the old account is off']) {
    const { source, dest, config, homeNow, identity } = await river(t, { chats: 3 })
    const move = config({ allowedApp: APPS, keepRotationKey: [] })
    identity.rotationKeys.push('did:key:zBackup')
    const before = structuredClone(identity)
    await assert.rejects(() => switchBack(move), /nothing to go back to/)
    await exportAccount(move)
    await createAccount(move)
    await switchIdentity(move)
    assert.notDeepEqual(identity, before)
    if (newHome.startsWith('in use')) { await runAll(move); await deactivateSource(move); assert.equal(source.account.active, false) }
    if (newHome === 'gone') await new Promise(resolve => { dest.server.close(resolve); dest.server.closeAllConnections() })
    await assert.rejects(() => switchBack({ ...move, recoveryKeyHex: undefined }), /ODP_MIGRATE_RECOVERY_KEY/)
    await switchBack(move)
    assert.deepEqual(identity, before, 'home, keys, handle and the key of the backup home')
    assert.deepEqual([homeNow(), source.account.active, dest.account.active], [source.origin, true, newHome === 'gone' ? dest.account.active : false])
    await assert.rejects(() => switchBack(move), /nothing to go back to/)
    if (newHome === 'gone') continue
    // A later move goes through once the operator of that home has deleted the account.
    dest.account = null
    dest.spaces.clear()
    dest.public.records.clear()
    await runAll(move)
    assert.deepEqual(dest.values(CHATS), source.values(CHATS))
  }
  const { config, identity } = await river(t)
  const move = config({ allowedApp: APPS })
  await runAll(move)
  identity.services.atproto_pds.endpoint = 'https://third.example'
  await assert.rejects(() => switchBack(move), /neither home of this move/)
})

test('the command line takes the documented options and prints the plan', async t => {
  const { source, dest, exportDir } = await river(t, { chats: 3 })
  const migrate = (args, env = {}) => new Promise(resolve => execFile(process.execPath, [new URL('./migrate.mjs', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), ...args], {
    env: { ...process.env, ODP_MIGRATE_SOURCE_PASSWORD: PASSWORDS.source, ...env },
  }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })))
  const options = ['--did', did, '--source', source.origin, '--dest', dest.origin, '--export-dir', exportDir, '--plc-url', 'http://127.0.0.1:1', '--allow-insecure']
  const good = await migrate(['plan', ...options, '--space', 'profile', '--leave-space', 'chats', '--allowed-app', `profile=${APPS[0]}`, '--overwrite-destination', 'profile', '--source-gone', '--collection', PROFILE])
  assert.deepEqual([good.code, good.stderr], [0, ''])
  assert.ok(good.stdout.includes(`moves: ${PROFILE_SPACE}: at the new home read by ${APPS[0]}`) && good.stdout.includes(`stays behind: ${CHATS}`))
  const bad = await migrate(['plan', ...options])
  assert.equal(bad.code, 1)
  assert.match(bad.stderr, /--allowed-app/)
  assert.match((await migrate(['--help'])).stdout, /--leave-space[\s\S]*--overwrite-destination[\s\S]*--source-gone[\s\S]*ODP_MIGRATE_DEST_BYPASS_KEY/)
})
