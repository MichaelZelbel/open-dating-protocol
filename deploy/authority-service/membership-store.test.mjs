import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { membershipStore } from './membership-store.mjs'

const DID = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const OTHER_DID = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'

function migrated(status = 'active') {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE admissions (
    sub TEXT PRIMARY KEY, did TEXT UNIQUE NOT NULL,
    admitted_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active'
  )`)
  db.prepare('INSERT INTO admissions VALUES (?,?,?,?)').run('old-cherishly-uuid', DID, 1, status)
  return { db, store: membershipStore(db) }
}

test('one DID can be verified by two clients and a recreated client account', () => {
  const { db, store } = migrated()
  assert.equal(store.getMember(DID).did, DID)
  assert.equal(store.getMember(DID).status, 'active')
  assert.equal(store.getGrant('old-cherishly-uuid').did, DID)
  db.exec('BEGIN IMMEDIATE')
  store.admit('another-client:subject-1', DID, 2)
  store.admit('new-cherishly-uuid', DID, 3)
  db.exec('COMMIT')
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM admission_grants WHERE did=?').get(DID).count, 3)
  assert.equal(store.getGrant('another-client:subject-1').did, DID)
  assert.equal(store.getGrant('new-cherishly-uuid').did, DID)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM memberships').get().count, 1)
  db.close()
})

test('a subject cannot overwrite its existing DID binding', () => {
  const { db, store } = migrated()
  db.exec('BEGIN IMMEDIATE')
  try {
    assert.throws(() => store.admit('old-cherishly-uuid', OTHER_DID, 2), /Client subject belongs/)
    db.exec('ROLLBACK')
  } catch (error) { db.exec('ROLLBACK'); throw error }
  assert.equal(store.getMember(OTHER_DID), undefined)
  assert.equal(store.getGrant('old-cherishly-uuid').did, DID)
  db.close()
})

test('withdrawal is DID-wide and a different verified client may rejoin', () => {
  const { db, store } = migrated()
  assert.equal(store.withdraw(DID), 1)
  assert.equal(store.getMember(DID).status, 'withdrawn')
  db.exec('BEGIN IMMEDIATE')
  store.admit('another-client:subject-1', DID, 2)
  db.exec('COMMIT')
  assert.equal(store.getMember(DID).status, 'active')
  db.close()
})

test('DID suspension survives migration and blocks every client', () => {
  const { db, store } = migrated('suspended')
  db.exec('BEGIN IMMEDIATE')
  try {
    assert.throws(() => store.admit('another-client:subject-1', DID, 2), /Suspended DID/)
    db.exec('ROLLBACK')
  } catch (error) { db.exec('ROLLBACK'); throw error }
  assert.equal(store.getMember(DID).status, 'suspended')
  assert.equal(store.getGrant('another-client:subject-1'), undefined)
  db.close()
})
