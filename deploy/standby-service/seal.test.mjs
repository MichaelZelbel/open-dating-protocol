import assert from 'node:assert/strict'
import { asPlcLookup, isPrimaryDownError, nextPrimaryDownSince, primaryStatus, spacePolicy, takeoverAllowedApps } from './common.mjs'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import http from 'node:http'
import { assertPublicHttps, blobMatchesCid, cidDigestHex, contentDigest, jfetch, unwrapSecret, wrapSecret } from './common.mjs'
import { newDeliveryKey, open, seal } from './seal.mjs'

test('only the holder of the delivery key can open a sealed value, and the context is bound', () => {
  const key = newDeliveryKey()
  const sealed = seal(key.publicJwk, Buffer.from('new password'), 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa')
  assert.equal(open(key.privateJwk, sealed).toString(), 'new password')
  assert.throws(() => open(newDeliveryKey().privateJwk, sealed))
  assert.throws(() => open(key.privateJwk, { ...sealed, aad: 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb' }))
  assert.throws(() => open(key.privateJwk, sealed, 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'), /different context/)
  assert.equal(open(key.privateJwk, sealed, 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa').toString(), 'new password')
  assert.throws(() => seal({ ...key.publicJwk, d: 'x' }, Buffer.from('x')))
})

test('content digest ignores order and changes with any edit', () => {
  const a = { collection: 'c', rkey: 'self', value: { b: 1, a: [1, 2] } }
  const b = { collection: 'c', rkey: 'two', value: { x: 'y' } }
  assert.equal(contentDigest([a, b]), contentDigest([b, { ...a, value: { a: [1, 2], b: 1 } }]))
  assert.notEqual(contentDigest([a, b]), contentDigest([a, { ...b, value: { x: 'z' } }]))
})

test('key wrapping round-trips and refuses a missing or wrong secret', () => {
  assert.equal(unwrapSecret('s3cret', wrapSecret('s3cret', 'abc')), 'abc')
  assert.throws(() => unwrapSecret('other', wrapSecret('s3cret', 'abc')))
  assert.throws(() => unwrapSecret('', wrapSecret('s3cret', 'abc')))
  assert.equal(unwrapSecret('', wrapSecret('', 'abc')), 'abc')
})

test('a blob is accepted only when its bytes hash to its CID', () => {
  const digest = createHash('sha256').update('hello').digest()
  const bytes = Buffer.concat([Buffer.from([1, 0x55, 0x12, 0x20]), digest])
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
  let bits = 0, value = 0, text = 'b'
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8
    while (bits >= 5) { text += alphabet[(value >> (bits - 5)) & 31]; bits -= 5 }
    value &= (1 << bits) - 1
  }
  if (bits) text += alphabet[(value << (5 - bits)) & 31]
  assert.equal(cidDigestHex(text), digest.toString('hex'))
  assert.equal(blobMatchesCid(text, Buffer.from('hello')), true)
  assert.equal(blobMatchesCid(text, Buffer.from('hello!')), false)
  assert.equal(cidDigestHex('not-a-cid'), null)
})

test('the primary home address must be public HTTPS', async () => {
  await assert.rejects(() => assertPublicHttps('http://pds.example.org'))
  await assert.rejects(() => assertPublicHttps('https://127.0.0.1'))
  await assert.rejects(() => assertPublicHttps('https://10.0.0.5:2583'))
  await assert.rejects(() => assertPublicHttps('https://[::1]/'))
  assert.equal(await assertPublicHttps('https://pds-a.odp.test', true), 'https://pds-a.odp.test')
})

test('guarded requests refuse a loopback address, and every response body is size-capped', async () => {
  await assert.rejects(() => jfetch('https://127.0.0.1:9/xrpc/_health', { guard: true }), /non-public/)
  await assert.rejects(() => jfetch('https://[::1]:9/xrpc/_health', { guard: true }), /non-public/)
  const server = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(`{"pad":"${'x'.repeat(5000)}"}`) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const url = `http://127.0.0.1:${server.address().port}/`
    assert.equal((await jfetch(url)).pad.length, 5000)
    await assert.rejects(() => jfetch(url, { maxBytes: 1000 }), /too large/)
  } finally { server.close() }
})

test('a truncated authentication tag is refused when opening a sealed object', () => {
  const key = newDeliveryKey()
  const sealed = seal(key.publicJwk, Buffer.from('secret'), 'ctx')
  assert.equal(open(key.privateJwk, sealed, 'ctx').toString(), 'secret')
  const short = { ...sealed, tag: Buffer.from(sealed.tag, 'base64url').subarray(0, 4).toString('base64url') }
  assert.throws(() => open(key.privateJwk, short, 'ctx'), /bad authentication tag/)
})

test('a takeover always lists the enrolling app and never publishes with an empty list', () => {
  const known = new Map([['cherishly', 'https://cherishly.example/client.json'], ['other', 'https://other.example/client.json']])
  assert.deepEqual(takeoverAllowedApps(known, 'cherishly', []), ['https://cherishly.example/client.json'])
  assert.deepEqual(takeoverAllowedApps(known, 'cherishly', ['other', 'gone', 'cherishly']), ['https://other.example/client.json', 'https://cherishly.example/client.json'])
  assert.equal(spacePolicy(takeoverAllowedApps(known, 'cherishly', [])).publicRead, true)
  const empty = spacePolicy([])
  assert.equal(empty.publicRead, false)
  assert.deepEqual(empty.allowedApps, [])
})

test('only failures of the primary count as the primary being down, not the PLC directory', async () => {
  const withCode = code => Object.assign(new Error(code), { code })
  for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE']) {
    assert.equal(isPrimaryDownError(withCode(code)), true, code)
  }
  assert.equal(isPrimaryDownError(Object.assign(new Error('t'), { name: 'TimeoutError' })), true)
  assert.equal(isPrimaryDownError(new TypeError('fetch failed')), true)
  assert.equal(isPrimaryDownError(Object.assign(new Error('x'), { status: 502 })), true)
  assert.equal(isPrimaryDownError(Object.assign(new Error('x'), { status: 404 })), false)
  assert.equal(isPrimaryDownError(new Error('some bug')), false)
  // a PLC directory outage is a TypeError from plain fetch, and must not count
  await assert.rejects(asPlcLookup(Promise.reject(new TypeError('fetch failed'))))
  const tagged = await asPlcLookup(Promise.reject(new TypeError('fetch failed'))).catch(e => e)
  assert.equal(isPrimaryDownError(tagged), false)
  const taggedTimeout = await asPlcLookup(Promise.reject(Object.assign(new Error('t'), { name: 'TimeoutError' }))).catch(e => e)
  assert.equal(isPrimaryDownError(taggedTimeout), false)
})

test('a truncated tag on a wrapped secret is refused', () => {
  const stored = wrapSecret('long random secret', 'hello')
  assert.equal(unwrapSecret('long random secret', stored), 'hello')
  const parts = stored.split(':')
  parts[4] = Buffer.from(parts[4], 'base64url').subarray(0, 4).toString('base64url')
  assert.throws(() => unwrapSecret('long random secret', parts.join(':')), /bad authentication tag/)
})

test('the status answer says unreachable only after a failure of the primary itself', async () => {
  const fresh = { fail_count: 0, primary_down_since: null, last_error: null }
  // a PLC directory outage: the sync fails, but the primary is not blamed
  const plcError = await asPlcLookup(Promise.reject(new TypeError('fetch failed'))).catch(e => e)
  const afterPlc = { ...fresh, fail_count: 1, last_error: 'fetch failed', primary_down_since: nextPrimaryDownSince(plcError, fresh, 1000) }
  assert.deepEqual(primaryStatus(afterPlc), { reachable: true, unreachableSince: null, consecutiveFailures: 1, lastError: 'fetch failed' })
  // the primary refuses connections
  const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
  const afterRefused = { ...fresh, fail_count: 1, last_error: refused.message, primary_down_since: nextPrimaryDownSince(refused, fresh, 2000) }
  assert.equal(primaryStatus(afterRefused).reachable, false)
  assert.equal(primaryStatus(afterRefused).unreachableSince, 2000)
  // the first time of going down is kept
  assert.equal(nextPrimaryDownSince(refused, afterRefused, 9000), 2000)
})
