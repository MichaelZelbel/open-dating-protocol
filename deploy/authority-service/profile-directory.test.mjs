import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { membershipStore } from './membership-store.mjs'
import { keepFeedNumbersRising, ownerProfileSpace, profileAppRegistry, profileDirectory, resolveProfileSharing } from './profile-directory.mjs'

const owner = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const otherOwner = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'
const origin = 'https://accounts.example.net'
const key = kid => {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return { ...publicKey.export({ format: 'jwk' }), kid }
}

const partners = {
  cherishly: { origin: 'https://cherishly.love', name: 'Cherishly', profilePublicJwk: key('cherishly-1') },
  spark: { origin: 'https://spark.example.net', name: 'Spark', profilePublicJwk: key('spark-1') },
  meet: { origin: 'https://meet.example.net', name: 'Meet', profilePublicJwk: key('meet-1') },
  legacy: { origin: 'https://legacy.example.net', name: 'Legacy' },
}
const registry = profileAppRegistry(partners, origin)

test('app metadata uses a unique client identity and publishes only a validated public key', () => {
  assert.deepEqual(registry.list().map(app => app.id), ['cherishly', 'spark', 'meet'])
  const metadata = registry.metadata('spark')
  assert.equal(metadata.client_id, origin + '/v1/apps/spark/client-metadata.json')
  assert.equal(metadata.token_endpoint_auth_method, 'private_key_jwt')
  assert.equal(metadata.jwks.keys[0].kid, 'spark-1')
  assert.equal(Object.hasOwn(metadata.jwks.keys[0], 'd'), false)
  assert.throws(() => registry.metadata('legacy'), /Unknown profile app/)
  assert.throws(() => profileAppRegistry({ ...partners, spark: { ...partners.spark, profilePublicJwk: { ...key('private'), d: 'private' } } }, origin), /public P-256/)
})

test('only approved apps with a key enter the effective audience', () => {
  assert.deepEqual(resolveProfileSharing({mode:'cherishly-only'},registry).appIds, [])
  assert.deepEqual(resolveProfileSharing({mode:'selected',appIds:['spark']},registry).appIds, ['spark'])
  assert.deepEqual(resolveProfileSharing({mode:'all',appIds:['spark','meet']},registry).appIds, ['meet','spark'])
  assert.deepEqual(resolveProfileSharing({mode:'all',appIds:['spark']},registry).appIds, ['spark'])
  assert.deepEqual(resolveProfileSharing({mode:'all',appIds:[]},registry).appIds, [])
  assert.throws(() => resolveProfileSharing({mode:'selected',appIds:['legacy']},registry), /valid profile sharing/)
  assert.throws(() => resolveProfileSharing({mode:'selected',appIds:['cherishly']},registry), /one other app/)
  assert.throws(() => resolveProfileSharing({mode:'cherishly-only',appIds:['spark']},registry), /no other apps/)
  assert.throws(() => resolveProfileSharing({mode:'selected',appIds:['spark','spark']},registry), /valid profile sharing/)
  assert.deepEqual(resolveProfileSharing({mode:'selected', appIds:['cherishly','spark']}, registry, 'spark').appIds, ['cherishly'])
})

test('an independent home offers discovery to Cherishly when a user shares with it', () => {
  const openMeetOrigin = 'https://accounts.open-meet.example'
  const openMeetRegistry = profileAppRegistry({
    cherishly: { ...partners.cherishly, profilePublicJwk: key('cherishly-open-meet') },
    meet: partners.meet,
    spark: partners.spark,
  }, openMeetOrigin)
  assert.equal(openMeetRegistry.metadata('cherishly').client_id, openMeetOrigin + '/v1/apps/cherishly/client-metadata.json')
  const db = new DatabaseSync(':memory:')
  try {
    membershipStore(db).admit('meet:member', owner, 1)
    const directory = profileDirectory(db)
    const local = resolveProfileSharing({ mode: 'home-only' }, openMeetRegistry, 'meet')
    directory.update(owner, local.appIds)
    assert.deepEqual(directory.page('cherishly', 0, 100), [])
    const shared = resolveProfileSharing({
      mode: 'selected', appIds: ['cherishly', 'meet', 'spark'],
    }, openMeetRegistry, 'meet')
    assert.deepEqual(shared.appIds, ['cherishly', 'spark'])
    directory.update(owner, shared.appIds)
    assert.equal(directory.page('cherishly', 0, 100)[0].spaceUri, ownerProfileSpace(owner))
    assert.equal(directory.page('spark', 0, 100)[0].spaceUri, ownerProfileSpace(owner))
    assert.deepEqual(directory.page('meet', 0, 100), [])
    assert.throws(() => resolveProfileSharing({ mode: 'cherishly-only' }, openMeetRegistry, 'meet'), /valid profile sharing/)
  } finally {
    db.close()
  }
})

test('the directory exposes only the allowed profile links and redacts them after removal', () => {
  const db = new DatabaseSync(':memory:')
  const members = membershipStore(db)
  const directory = profileDirectory(db)
  members.admit('one',owner,1)
  members.admit('two',otherOwner,1)
  directory.update(owner,[])
  assert.deepEqual(directory.page('spark',0,100), [])
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM owner_profiles').get().n, 0)

  directory.update(owner,['spark'])
  directory.update(otherOwner,['meet','spark'])
  const spark = directory.page('spark',0,100)
  const meet = directory.page('meet',0,100)
  assert.deepEqual(spark.map(event => event.did),[owner,otherOwner])
  assert.deepEqual(meet.map(event => event.did),[otherOwner])
  assert.equal(spark[0].spaceUri,ownerProfileSpace(owner))
  assert.deepEqual(directory.page('spark',spark[0].seq,1),[spark[1]])

  directory.update(owner,['spark'])
  assert.deepEqual(directory.page('spark',spark.at(-1).seq,100),[])
  directory.update(owner,[])
  const after = directory.page('spark',spark.at(-1).seq,100)
  assert.deepEqual(after,[{seq:after[0].seq,profileId:spark[0].profileId,removed:true}])
  assert.equal(directory.page('spark',0,100).some(event => event.did === owner),false)
  members.withdraw(otherOwner)
  assert.equal(directory.page('meet',0,100).some(event => event.did),false)
  db.close()
})

test('an app that is ahead of a home restored from a backup still hears about the next revocation', () => {
  const open = () => {
    const db = new DatabaseSync(':memory:')
    const members = membershipStore(db)
    const directory = profileDirectory(db)
    for (const did of [owner, otherOwner]) members.admit(`spark:${did}`, did, 1)
    return { db, directory }
  }
  const start = Date.parse('2026-12-29T00:00:00Z')
  const live = open()
  keepFeedNumbersRising(live.db, ['owner_profile_events'], start)
  live.directory.update(owner, ['spark'])
  const inBackup = live.directory.page('spark', 0, 100).at(-1).seq
  live.directory.update(otherOwner, ['spark'])
  const cursor = live.directory.page('spark', 0, 100).at(-1).seq
  assert.ok(cursor > inBackup)

  // The server is lost. The backup knows the first event only, and the restored service starts later.
  const restored = open()
  restored.db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('owner_profile_events', ?)").run(inBackup - 1)
  restored.directory.update(owner, ['spark'])
  assert.equal(restored.directory.page('spark', 0, 100).at(-1).seq, inBackup)
  keepFeedNumbersRising(restored.db, ['owner_profile_events'], start + 3600000)
  restored.directory.update(owner, [])
  const page = restored.directory.page('spark', cursor, 100)
  assert.deepEqual(page.map(event => event.removed), [true])
  assert.ok(Number.isSafeInteger(page[0].seq))
})

test('feed numbers never go back, also when the clock does', () => {
  const db = new DatabaseSync(':memory:')
  membershipStore(db)
  profileDirectory(db)
  const seq = () => db.prepare("SELECT seq FROM sqlite_sequence WHERE name='owner_profile_events'").get().seq
  keepFeedNumbersRising(db, ['owner_profile_events'], 2000)
  keepFeedNumbersRising(db, ['owner_profile_events'], 1000)
  assert.equal(seq(), 2000)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_sequence WHERE name='owner_profile_events'").get().n, 1)
})
