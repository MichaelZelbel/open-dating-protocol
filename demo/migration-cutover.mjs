import assert from 'node:assert/strict'
import { call, xrpc } from './migration-startup.mjs'

export async function cutover({ home, did, space, records, blobs, readerHeaders, recordProof, deactivateSource, report }) {
  for (const [collection, rkey, record] of records) {
    const proof = await recordProof(collection, rkey)
    const got = await call(xrpc(home, 'com.atproto.space.getRecord', { space, repo: did, collection, rkey }), {
      headers: { ...await readerHeaders(), 'accept-signature': proof.acceptSignature }, raw: true,
    })
    assert.equal(got.status, 200, `Rowan's read of ${collection}/${rkey}: ${got.bytes}`)
    const data = JSON.parse(got.bytes)
    await proof.verify(data, got.headers)
    assert.deepEqual(data.value, record, `Rowan's read of ${collection}/${rkey}`)
  }
  for (const [cid, bytes] of blobs) {
    const got = await call(xrpc(home, 'com.atproto.space.getBlob', { space, repo: did, cid }), {
      headers: await readerHeaders(), raw: true,
    })
    assert.equal(got.status, 200, `Rowan's read of blob ${cid}`)
    assert.deepEqual(got.bytes, bytes, `Rowan's bytes for blob ${cid}`)
  }
  report()
  console.log('ODP_MIGRATION: member-verified')
  await deactivateSource()
  console.log('ODP_MIGRATION: source-deactivated')
}
