import assert from 'node:assert/strict'
import test from 'node:test'
import { alphaToBeta, betaToAlpha, buildConfig, convertAlphaContent, destinationPolicy, hostDid, parseSpaceUri, plan, refuseAlphaAddressesInContent, rotationKeyList, sameRecords, spaceKey, spaceUri } from './lib.mjs'

const did = 'did:plc:abcdefghijklmnopqrstuvwx'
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
  refuseAlphaAddressesInContent(records, { sourceAlpha: false }, space)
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

test('--keep-allowed-apps copies the policy app list unchanged and excludes --allowed-app', () => {
  const policy = { $type: 'com.atproto.memberspace.policy', publicRead: true, allowedApps: ['https://accounts.example/v1/apps/x/client-metadata.json'] }
  assert.deepEqual(destinationPolicy(policy, undefined, true), policy)
  assert.throws(() => destinationPolicy(policy, undefined, false), /--allowed-app/)
  assert.equal(buildConfig({ ...base, keepAllowedApps: true }, {}).keepAllowedApps, true)
  assert.throws(() => buildConfig({ ...base, keepAllowedApps: true, allowedApp: ['none'] }, {}), /exclude each other/)
})

test('the live-move options are read from the flags', () => {
  const config = buildConfig({ ...base, readmitMembers: true, serviceAuthTtl: '3000' }, {})
  assert.equal(config.readmitMembers, true)
  assert.equal(config.serviceAuthTtl, 3000)
  assert.equal(buildConfig(base, {}).serviceAuthTtl, undefined)
})
