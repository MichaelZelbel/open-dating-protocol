import assert from 'node:assert/strict'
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
