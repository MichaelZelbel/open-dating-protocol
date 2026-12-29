import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { destroyCopy, giveToOwner, openStore, readAllSealed, readChats, readCopy, removeChats, sealedNames, writeChats, writeCopy, writeSealedFile } from './store.mjs'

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

// The operator command and register-app.mjs run as root, the service as its own user. `giveToOwner` is seen here through
// stand-ins for the three system calls, so this runs on every machine; the test below it is the real thing for root.
test('what root makes in the data folder belongs to the owner of that folder', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-standby-owner-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const given = new Map()
  const { statSync } = fs
  t.mock.method(process, 'getuid', () => 0)
  t.mock.method(fs, 'statSync', (file, ...rest) => (String(file) === dir ? { uid: 4242, gid: 4343 } : statSync(file, ...rest)))
  t.mock.method(fs, 'lchownSync', (file, uid, gid) => given.set(path.relative(dir, file), `${uid}:${gid}`))
  const store = openStore(dir)
  store.insert(row())
  store.db.close()
  assert.deepEqual([given.get('copies'), given.get('standby.sqlite')], ['4242:4343', '4242:4343'])
  assert.deepEqual([...given.values()].filter(owner => owner !== '4242:4343'), [])
  // A whole folder with everything in it, for the snapshot of a takeover.
  given.clear()
  writeCopy(path.join(dir, 'copies', 'member'), { records: [], blobs: new Map([['cid1', Buffer.from('x')]]), manifest: { rev: '1', blobs: [] } })
  giveToOwner(dir, path.join(dir, 'copies', 'member'))
  assert.deepEqual([...given.keys()].sort(), ['', 'blobs', path.join('blobs', 'cid1'), 'manifest.json', 'records.json', 'sealed'].map(name => path.join('copies', 'member', name)).sort())
  // Everybody else leaves the owners alone.
  given.clear()
  process.getuid.mock.mockImplementation(() => 4242)
  giveToOwner(dir, path.join(dir, 'copies', 'member'))
  assert.equal(given.size, 0)
})

test('a copy that cannot be deleted completely loses nothing, and the same call works later', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-standby-delete-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const target = path.join(dir, 'member')
  const { rmSync } = fs
  for (const moved of [false, true]) {
    writeCopy(target, { records: [{ collection: 'c', rkey: 'self', value: {} }], blobs: new Map([['cid1', Buffer.from('bytes')]]), manifest: { rev: '1', blobs: [{ cid: 'cid1', size: 5 }] } })
    writeSealedFile(path.join(target, 'sealed', 'intimate.json'), { v: 1 })
    writeChats(target, { records: [{ collection: 'c', rkey: 'm1', value: {} }], manifest: { rev: 'c' } })
    fs.cpSync(target, `${target}.takeover`, { recursive: true })
    // The copy is under its other name when the process stopped while it was replaced.
    if (moved) fs.renameSync(target, `${target}.old`)
    const refuse = t.mock.method(fs, 'rmSync', (file, ...rest) => {
      if (String(file).includes('.takeover') && fs.existsSync(file)) throw Object.assign(new Error(`EACCES: permission denied, unlink '${file}'`), { code: 'EACCES' })
      return rmSync(file, ...rest)
    })
    for (let tries = 0; tries < 2; tries += 1) {
      assert.throws(() => destroyCopy(target), /EACCES/)
      assert.deepEqual([readCopy(target).records.length, readChats(target).records.length, sealedNames(target)], [1, 1, ['intimate']])
    }
    // Half of a snapshot must not be taken for a whole one by a later run.
    assert.equal(fs.existsSync(`${target}.takeover`), false)
    refuse.mock.restore()
    const tally = destroyCopy(target)
    assert.deepEqual([tally.records, tally.blobs, tally.sealed, tally.chatRecords], [1, 1, 1, 1])
    assert.deepEqual(fs.readdirSync(dir), [])
  }
})

test('a new copy is complete on the disk before it takes the place of the one before', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-standby-flush-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const target = path.join(dir, 'member')
  const picture = Buffer.from('a fictional picture')
  const copy = blob => ({ records: [], blobs: new Map([['cid1', blob]]), repoCar: Buffer.from('car'), manifest: { rev: '1', blobs: [{ cid: 'cid1', size: picture.length }] } })
  // What happens to files, in its order: which file was flushed, and which folder got which name.
  const events = []
  const open = new Map()
  const { openSync, fsyncSync, renameSync } = fs
  t.mock.method(fs, 'openSync', (file, ...rest) => { const fd = openSync(file, ...rest); open.set(fd, path.relative(dir, String(file))); return fd })
  t.mock.method(fs, 'fsyncSync', fd => { events.push(open.get(fd)); fsyncSync(fd) })
  t.mock.method(fs, 'renameSync', (from, to) => { events.push(`${path.relative(dir, from)} -> ${path.relative(dir, to)}`); renameSync(from, to) })
  const files = folder => fs.readdirSync(folder, { recursive: true }).filter(name => fs.statSync(path.join(folder, name)).isFile())
  const flushedBefore = (rename, folder) => { const at = events.indexOf(rename); assert(at >= 0, `${rename}: ${events}`); return files(folder).filter(name => !events.slice(0, at).includes(path.join(rename.split(' -> ')[0], name))) }

  writeCopy(target, copy(picture))
  writeSealedFile(path.join(target, 'sealed', 'intimate.json'), { v: 1 })
  writeChats(target, { records: [], spaceStar: Buffer.from('star'), manifest: { rev: 'c' } })
  const chats = path.join('member', 'chats')
  assert.deepEqual(flushedBefore(`${chats}.staging -> ${chats}`, path.join(target, 'chats')), [])
  // Also the files that are only carried over: the picture, the sealed record and the chats.
  events.length = 0
  writeCopy(target, copy(null))
  assert.equal(files(target).length, 8)
  assert.deepEqual(flushedBefore('member.staging -> member', target), [])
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
