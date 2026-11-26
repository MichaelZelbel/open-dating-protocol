import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { registerFeedClient } from './feed-client.mjs'

const hash = (token) => createHash('sha256').update(token).digest('hex')

test('a feed token deleted from the home stays deleted across a restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-feed-'))
  try {
    const dbFile = path.join(dir, 'admission.sqlite')
    const db = new DatabaseSync(dbFile)
    db.exec('CREATE TABLE feed_clients (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL)')
    const lookup = () => db.prepare('SELECT id FROM feed_clients WHERE token_hash=?').get(hash('t'))
    const markerFile = path.join(dir, 'space.json')
    const args = { dbFile, appId: 'app', token: 't', markerFile }
    registerFeedClient(args)
    assert.equal(lookup().id, 'app')
    db.prepare('DELETE FROM feed_clients WHERE id=?').run('app')
    fs.writeFileSync(markerFile, '{}')
    registerFeedClient(args)
    assert.equal(lookup(), undefined)
    db.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
