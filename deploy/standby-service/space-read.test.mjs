import assert from 'node:assert/strict'
import test from 'node:test'
import { readSpaceRecords } from './space-read.mjs'

test('record paging applies the byte budget to the stored array across pages', async () => {
  const records = ['one', 'two', 'three'].map(rkey => ({ collection: 'example.test.record', rkey, value: { text: '¡Hola!' } }))
  const twoRecordBytes = Buffer.byteLength(JSON.stringify(records.slice(0, 2)))
  const page = async cursor => {
    const index = Number(cursor ?? 0)
    return { records: [records[index]], ...(index < records.length - 1 ? { cursor: String(index + 1) } : {}) }
  }
  assert.deepEqual(await readSpaceRecords(page, 3, { maxBytes: Buffer.byteLength(JSON.stringify(records)) }), records)
  let fetched = 0
  await assert.rejects(() => readSpaceRecords(cursor => {
    fetched += 1
    return page(cursor)
  }, 3, { maxBytes: twoRecordBytes - 1 }), { status: 413 })
  assert.equal(fetched, 2)
})
