import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { destroyCopy, openStore, readAllSealed, readChats, readCopy, removeChats, sealedNames, writeChats, writeCopy, writeSealedFile } from './store.mjs'

const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const row = extra => ({
  did, app_id: 'cherishly', status: 'pending', rotation_key: 'plain:x', rotation_did: 'did:key:zx', recovery_key: 'did:key:zy',
  delivery_jwk: '{}', created_at: 1, ...extra,
})

test('copies are replaced atomically, keep sealed records and unchanged blobs, and delete with a tally', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-standby-test-'))
  let store
  try {
    store = openStore(dir)
    store.insert(row())
    assert.equal(store.get(did).status, 'pending')
    store.update(did, { status: 'active' })
    assert.equal(store.all('active').length, 1)
    assert.throws(() => store.update(did, { nonsense: 1 }))

    const target = store.dir(did)
    const blob = Buffer.from('bytes')
    writeCopy(target, {
      records: [{ collection: 'c', rkey: 'self', value: { a: 1 } }], blobs: new Map([['cid1', blob]]), repoCar: Buffer.from('car'),
      manifest: { rev: '1', blobs: [{ cid: 'cid1', mime: 'image/png', size: blob.length }] },
    })
    fs.mkdirSync(path.join(target, 'sealed'), { recursive: true })
    fs.writeFileSync(path.join(target, 'sealed', 'intimate.json'), '{"v":1}')
    // A later sync reuses the blob it already holds and drops the one no longer referenced.
    writeCopy(target, {
      records: [{ collection: 'c', rkey: 'self', value: { a: 2 } }], blobs: new Map([['cid1', null]]), repoCar: null,
      manifest: { rev: '2', blobs: [{ cid: 'cid1', mime: 'image/png', size: blob.length }] },
    })
    assert.equal(readCopy(target).records[0].value.a, 2)
    assert.deepEqual(fs.readFileSync(path.join(target, 'blobs', 'cid1')), blob)
    assert.equal(fs.readFileSync(path.join(target, 'repo.car'), 'utf8'), 'car')
    assert.deepEqual(sealedNames(target), ['intimate'])
    assert.equal(fs.existsSync(`${target}.staging`) || fs.existsSync(`${target}.old`), false)

    const tally = destroyCopy(target)
    assert.deepEqual({ records: tally.records, blobs: tally.blobs, sealed: tally.sealed }, { records: 1, blobs: 1, sealed: 1 })
    assert.equal(fs.existsSync(target), false)
    store.remove(did)
    store.recordRemoval(did)
    assert.equal(store.get(did), undefined)
  } finally {
    store?.db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('sealed records are written through a temporary file, and one unreadable record does not hide the others', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-sealed-'))
  try {
    writeSealedFile(path.join(dir, 'sealed', 'intimate.json'), { v: 1, ct: 'a' })
    writeSealedFile(path.join(dir, 'sealed', 'intimate.json'), { v: 1, ct: 'b' })
    assert.deepEqual(fs.readdirSync(path.join(dir, 'sealed')), ['intimate.json'])
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'sealed', 'intimate.json')).mode & 0o777, 0o600)
    // a crashed write leaves only a dot-prefixed temporary file, which is not listed
    fs.writeFileSync(path.join(dir, 'sealed', '.other.json.1.tmp'), '{"v"')
    fs.writeFileSync(path.join(dir, 'sealed', 'broken.json'), '{"v":1,"ct"')
    assert.deepEqual(sealedNames(dir).sort(), ['broken', 'intimate'])
    const { sealed, unreadable } = readAllSealed(dir)
    assert.deepEqual(sealed.intimate, { v: 1, ct: 'b' })
    assert.equal('broken' in sealed, false)
    assert.deepEqual(Object.keys(sealed), ['intimate'])
    assert.match(unreadable.broken, /Unreadable/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('a stopped swap keeps the last complete profile and chat copies available for reads and later writes', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-standby-recover-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const target = path.join(dir, 'member')
  const chats = path.join(target, 'chats')
  const profile = rev => ({ records: [], blobs: new Map(), manifest: { rev, blobs: [] } })
  const chat = rev => ({ records: [{ collection: 'example.test.chat', rkey: 'self', value: { rev } }], manifest: { rev } })
  const stopSwap = directory => {
    fs.renameSync(directory, `${directory}.old`)
    fs.mkdirSync(`${directory}.staging`)
    fs.writeFileSync(path.join(`${directory}.staging`, 'manifest.json'), '{"rev":"partial"}')
  }

  writeCopy(target, profile('profile 1'))
  writeChats(target, chat('chat 1'))
  writeSealedFile(path.join(target, 'sealed', 'record.json'), { v: 1 })
  stopSwap(chats)
  stopSwap(target)
  assert.equal(readCopy(target).manifest.rev, 'profile 1')
  assert.equal(readChats(target).manifest.rev, 'chat 1')
  assert.deepEqual(sealedNames(target), ['record'])

  writeCopy(target, profile('profile 2'))
  assert.equal(readCopy(target).manifest.rev, 'profile 2')
  assert.equal(readChats(target).manifest.rev, 'chat 1')
  stopSwap(chats)
  writeChats(target, chat('chat 2'))
  assert.equal(readChats(target).manifest.rev, 'chat 2')

  stopSwap(chats)
  stopSwap(target)
  removeChats(target)
  assert.equal(readChats(target), null)
  assert.equal(fs.existsSync(path.join(`${target}.old`, 'chats.staging')), false)
  assert.equal(destroyCopy(target).sealed, 1)
  assert.deepEqual(fs.readdirSync(dir), [])
})
