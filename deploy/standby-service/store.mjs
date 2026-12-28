import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const slug = did => createHash('sha256').update(did).digest('hex').slice(0, 32)

export function openStore(dataDir) {
  fs.mkdirSync(path.join(dataDir, 'copies'), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path.join(dataDir, 'standby.sqlite'))
  // The server and the operator command open this file at the same time.
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;')
  db.exec(`CREATE TABLE IF NOT EXISTS apps (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS enrollments (
  did TEXT PRIMARY KEY, app_id TEXT NOT NULL, status TEXT NOT NULL,
  rotation_key TEXT NOT NULL, rotation_did TEXT NOT NULL, recovery_key TEXT NOT NULL,
  delivery_jwk TEXT NOT NULL, shared_apps TEXT NOT NULL DEFAULT '[]', handle TEXT, primary_pds TEXT,
  created_at INTEGER NOT NULL, activated_at INTEGER,
  last_rev TEXT, last_repo_rev TEXT, last_synced_at INTEGER, last_checked_at INTEGER, last_ok_at INTEGER,
  record_count INTEGER NOT NULL DEFAULT 0, blob_count INTEGER NOT NULL DEFAULT 0, byte_count INTEGER NOT NULL DEFAULT 0,
  digest TEXT, fail_count INTEGER NOT NULL DEFAULT 0, last_error TEXT, primary_down_since INTEGER,
  takeover_state TEXT, takeover_result TEXT,
  member_email TEXT, chat_state TEXT, chat_rev TEXT, chat_records INTEGER NOT NULL DEFAULT 0, chat_digest TEXT,
  chat_synced_at INTEGER, chat_checked_at INTEGER, chat_error TEXT, primary_down_seen_at INTEGER);
CREATE TABLE IF NOT EXISTS removals (did_hash TEXT PRIMARY KEY, enrollment_removed_at INTEGER NOT NULL);`)
  // last_synced_at is when the copy's content last changed; last_ok_at is when a poll last found the copy
  // current (see assessCopy). A store made before it existed gets the column; a row whose last check did not fail
  // was current at that check.
  if (!db.prepare('PRAGMA table_info(enrollments)').all().some(c => c.name === 'last_ok_at')) {
    try {
      db.exec('ALTER TABLE enrollments ADD COLUMN last_ok_at INTEGER')
      db.exec('UPDATE enrollments SET last_ok_at=last_checked_at WHERE fail_count=0 AND last_checked_at IS NOT NULL')
    } catch (error) { if (!/duplicate column/i.test(String(error.message))) throw error }
  }
  // Columns added after the first release: member_email (wrapped with the service key), the chat copy's state, and
  // when a poll last failed to connect to the home (see recordedDownSince).
  for (const [name, type] of [['member_email', 'TEXT'], ['chat_state', 'TEXT'], ['chat_rev', 'TEXT'], ['chat_records', 'INTEGER NOT NULL DEFAULT 0'],
    ['chat_digest', 'TEXT'], ['chat_synced_at', 'INTEGER'], ['chat_checked_at', 'INTEGER'], ['chat_error', 'TEXT'], ['primary_down_seen_at', 'INTEGER']]) {
    if (db.prepare('PRAGMA table_info(enrollments)').all().some(c => c.name === name)) continue
    try { db.exec(`ALTER TABLE enrollments ADD COLUMN ${name} ${type}`) } catch (error) { if (!/duplicate column/i.test(String(error.message))) throw error }
  }
  const byDid = db.prepare('SELECT * FROM enrollments WHERE did=?')
  const columns = new Set(db.prepare('PRAGMA table_info(enrollments)').all().map(c => c.name))
  return {
    db,
    app: token => db.prepare('SELECT id FROM apps WHERE token_hash=?').get(createHash('sha256').update(token).digest('hex'))?.id,
    get: did => byDid.get(did),
    all: status => db.prepare('SELECT * FROM enrollments WHERE status=?').all(status),
    everyone: () => db.prepare('SELECT * FROM enrollments ORDER BY created_at, did').all(),
    insert(row) {
      const keys = Object.keys(row)
      db.prepare(`INSERT INTO enrollments (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(k => row[k]))
    },
    update(did, patch) {
      const keys = Object.keys(patch)
      for (const key of keys) if (!columns.has(key)) throw new Error(`Unknown column ${key}`)
      db.prepare(`UPDATE enrollments SET ${keys.map(k => `${k}=?`).join(',')} WHERE did=?`).run(...keys.map(k => patch[k]), did)
    },
    remove: did => db.prepare('DELETE FROM enrollments WHERE did=?').run(did),
    dir: did => path.join(dataDir, 'copies', slug(did)),
    recordRemoval: did => db.prepare('INSERT OR REPLACE INTO removals (did_hash,enrollment_removed_at) VALUES (?,?)').run(slug(did), Date.now()),
  }
}


// After a process stops between the two renames, the last complete generation is
// still under .old. The .staging generation is never read, even if it looks complete.
export function currentCopyPath(target) {
  return !fs.existsSync(target) && fs.existsSync(`${target}.old`) ? `${target}.old` : target
}

function recoverCopyPath(target) {
  const current = currentCopyPath(target)
  if (current !== target) fs.renameSync(current, target)
}

function replaceCopyPath(staging, target) {
  const old = `${target}.old`
  fs.rmSync(old, { recursive: true, force: true })
  if (fs.existsSync(target)) fs.renameSync(target, old)
  try { fs.renameSync(staging, target) }
  catch (error) { recoverCopyPath(target); throw error }
  fs.rmSync(old, { recursive: true, force: true })
}

// Write a new complete generation beside the previous one, then install it.
export function writeCopy(dir, { records, blobs, repoCar, spaceStar, manifest }) {
  const staging = `${dir}.staging`
  recoverCopyPath(dir)
  fs.rmSync(staging, { recursive: true, force: true })
  fs.mkdirSync(path.join(staging, 'blobs'), { recursive: true, mode: 0o700 })
  fs.mkdirSync(path.join(staging, 'sealed'), { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(staging, 'records.json'), JSON.stringify(records), { mode: 0o600 })
  fs.writeFileSync(path.join(staging, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 })
  if (repoCar) fs.writeFileSync(path.join(staging, 'repo.car'), repoCar, { mode: 0o600 })
  // Never carried over from an earlier copy: an archive that does not match these records must not be restored later.
  if (spaceStar) fs.writeFileSync(path.join(staging, 'space.star'), spaceStar, { mode: 0o600 })
  // Reuse blobs and sealed records already held; bytes never change for a given CID.
  for (const [cid, bytes] of blobs) {
    if (bytes) fs.writeFileSync(path.join(staging, 'blobs', cid), bytes, { mode: 0o600 })
    else fs.copyFileSync(path.join(dir, 'blobs', cid), path.join(staging, 'blobs', cid))
  }
  if (fs.existsSync(path.join(dir, 'sealed'))) fs.cpSync(path.join(dir, 'sealed'), path.join(staging, 'sealed'), { recursive: true })
  // The chat copy belongs to the member's chat Space and is replaced only by writeChats.
  const chats = currentCopyPath(path.join(dir, 'chats'))
  if (fs.existsSync(chats)) fs.cpSync(chats, path.join(staging, 'chats'), { recursive: true })
  if (!repoCar && fs.existsSync(path.join(dir, 'repo.car'))) fs.copyFileSync(path.join(dir, 'repo.car'), path.join(staging, 'repo.car'))
  replaceCopyPath(staging, dir)
}

export function readCopy(dir) {
  const current = currentCopyPath(dir)
  const read = name => JSON.parse(fs.readFileSync(path.join(current, name), 'utf8'))
  return { records: read('records.json'), manifest: read('manifest.json') }
}

export function readCopyManifest(dir) {
  return JSON.parse(fs.readFileSync(path.join(currentCopyPath(dir), 'manifest.json'), 'utf8'))
}

// The chat Space's copy, kept beside the profile copy: every record, the Space archive when the host gave one at the
// same revision, and a manifest with the revision and digest. Replaced whole (never record by record), so a copy that
// exists is always one complete read of the Space.
export function writeChats(dir, { records, spaceStar, manifest }) {
  recoverCopyPath(dir)
  const target = path.join(dir, 'chats')
  const staging = `${target}.staging`
  recoverCopyPath(target)
  fs.rmSync(staging, { recursive: true, force: true })
  fs.mkdirSync(staging, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(staging, 'records.json'), JSON.stringify(records), { mode: 0o600 })
  fs.writeFileSync(path.join(staging, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 })
  if (spaceStar) fs.writeFileSync(path.join(staging, 'space.star'), spaceStar, { mode: 0o600 })
  replaceCopyPath(staging, target)
}

export function readChats(dir) {
  const target = currentCopyPath(path.join(currentCopyPath(dir), 'chats'))
  if (!fs.existsSync(path.join(target, 'manifest.json'))) return null
  const read = name => JSON.parse(fs.readFileSync(path.join(target, name), 'utf8'))
  return { records: read('records.json'), manifest: read('manifest.json'), starFile: fs.existsSync(path.join(target, 'space.star')) ? path.join(target, 'space.star') : null }
}

export function hasChatCopy(dir) {
  const target = currentCopyPath(path.join(currentCopyPath(dir), 'chats'))
  return fs.existsSync(path.join(target, 'manifest.json')) && fs.existsSync(path.join(target, 'records.json'))
}

// After `run --skip-chats` the takeover is complete for the app, but the chats exist only in the copy here. True until
// a later run has restored them.
export function chatsWaiting(e, dir) {
  if (e.status !== 'taken-over' || JSON.parse(e.takeover_result).chats?.skipped !== true) return false
  return hasChatCopy(`${dir}.takeover`) || hasChatCopy(dir)
}

export function removeChats(dir) {
  for (const root of [dir, `${dir}.staging`, `${dir}.old`]) {
    for (const name of ['chats', 'chats.staging', 'chats.old']) fs.rmSync(path.join(root, name), { recursive: true, force: true })
  }
}

export function sealedNames(dir) {
  const target = path.join(currentCopyPath(dir), 'sealed')
  try { return fs.readdirSync(target).filter(name => name.endsWith('.json') && !name.startsWith('.')).map(name => name.replace(/\.json$/, '')) } catch { return [] }
}

// Write a sealed record through a temporary file in the same folder and rename it, so a
// crash mid-write leaves the old record (or none), never a truncated one.
export function writeSealedFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`)
  try {
    fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 })
    fs.renameSync(temp, file)
  } catch (error) {
    fs.rmSync(temp, { force: true })
    throw error
  }
}

// Every sealed record of a member. A record that cannot be read is reported on its own
// (left out of `sealed`, named in `unreadable`) so one damaged file never hides the others.
export function readAllSealed(dir) {
  dir = currentCopyPath(dir)
  const sealed = {}
  const unreadable = {}
  for (const name of sealedNames(dir)) {
    try { sealed[name] = JSON.parse(fs.readFileSync(path.join(dir, 'sealed', `${name}.json`), 'utf8')) } catch (error) {
      unreadable[name] = `Unreadable: ${String(error.message).slice(0, 120)}`
    }
  }
  return { sealed, unreadable }
}

// Remove the whole copy and report exactly what was deleted.
export function destroyCopy(dir) {
  const tally = { records: 0, blobs: 0, sealed: 0, bytes: 0 }
  const current = currentCopyPath(dir)
  if (fs.existsSync(current)) {
    try { tally.records = JSON.parse(fs.readFileSync(path.join(current, 'records.json'), 'utf8')).length } catch {}
    // Only added when a chat copy existed, so the receipt of a member without chats keeps its old shape.
    try {
      const chats = currentCopyPath(path.join(current, 'chats'))
      tally.chatRecords = JSON.parse(fs.readFileSync(path.join(chats, 'records.json'), 'utf8')).length
      for (const name of fs.readdirSync(chats)) tally.bytes += fs.statSync(path.join(chats, name)).size
    } catch {}
    const count = (sub, key) => {
      const target = path.join(current, sub)
      if (!fs.existsSync(target)) return
      for (const name of fs.readdirSync(target)) { tally[key] += 1; tally.bytes += fs.statSync(path.join(target, name)).size }
    }
    count('blobs', 'blobs'); count('sealed', 'sealed')
  }
  for (const target of [dir, `${dir}.staging`, `${dir}.old`, `${dir}.takeover`, `${dir}.takeover.partial`]) fs.rmSync(target, { recursive: true, force: true })
  return tally
}
