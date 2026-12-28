import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { openStore } from './store.mjs'

const command = path.join(path.dirname(fileURLToPath(import.meta.url)), 'takeover-cli.mjs')
const run = (args, env = {}) => spawnSync(process.execPath, [command, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } })
const did = letter => `did:plc:${letter.repeat(24)}`

function standby(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const store = openStore(dir)
  const add = (letter, row) => store.insert({ did: did(letter), app_id: 'cherishly', status: 'active', rotation_key: 'x', rotation_did: 'y', recovery_key: 'z', delivery_jwk: '{}', created_at: letter.charCodeAt(0), ...row })
  // Nothing listens on these ports, so a takeover that did start would fail, and the row would show it.
  const env = {
    ODP_STANDBY_DATA: dir, ODP_STANDBY_PDS_URL: 'http://127.0.0.1:1', ODP_STANDBY_PUBLIC_PDS_URL: 'https://standby.example', ODP_STANDBY_ACCOUNTS_ORIGIN: 'https://127.0.0.1:1',
    ODP_STANDBY_PLC_URL: 'http://127.0.0.1:1', ODP_ALLOW_LOCAL_PLC: 'true', ODP_STANDBY_KEY_SECRET: 'example standby secret for tests', PDS_ADMIN_PASSWORD: 'example password for tests',
  }
  return { store, add, env }
}

test('a flag or word the command does not know is refused before anything happens', t => {
  const { store, add, env } = standby(t)
  add('a', { last_synced_at: 1 })
  const before = JSON.stringify(store.get(did('a')))
  store.db.close()
  for (const args of [
    ['run', did('a'), '--dry-run'], ['run', did('a'), '--force', '--accept-oldcopy'], ['run', did('a'), 'now'], ['run', did('a'), '--force=no'], ['abort', did('a'), '--force'],
    ['plan', did('a'), '--skip-chats'], ['list', '--all'], ['list', did('a')], ['run'], ['run', '--force'], ['abort', 'river.example'], ['takeover', did('a')], [],
  ]) {
    const result = run(args, env)
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`)
    assert.match(result.stderr, /Usage: takeover-cli\.mjs list \| /)
    assert.equal(result.stdout, '')
  }
  // It does not even need the settings for that.
  assert.equal(run(['run', did('a'), '--dry-run']).status, 2)
  const after = openStore(env.ODP_STANDBY_DATA)
  assert.equal(JSON.stringify(after.get(did('a'))), before)
  after.db.close()
})

test('list shows every member and what is unfinished', t => {
  const { store, add, env } = standby(t)
  const day = Date.UTC(2026, 11, 1)
  add('a', { last_synced_at: day, last_ok_at: day, fail_count: 3, last_error: 'The Space references more than 100 blobs' })
  add('b', { status: 'pending' })
  add('c', { status: 'takeover-running', takeover_state: JSON.stringify({ step: 'public', password: 'plain:secret' }) })
  add('d', { status: 'taken-over', takeover_result: JSON.stringify({ chats: { restored: false, skipped: true } }), chat_records: 12 })
  fs.mkdirSync(path.join(store.dir(did('d')), 'chats'), { recursive: true })
  for (const name of ['records.json', 'manifest.json']) fs.writeFileSync(path.join(store.dir(did('d')), 'chats', name), '{}')
  add('e', { status: 'taken-over', takeover_result: JSON.stringify({ chats: { restored: true } }) })
  store.db.close()
  const result = run(['list'], env)
  assert.equal(result.status, 0, result.stderr)
  const lines = result.stdout.trim().split('\n')
  assert.deepEqual(lines.map(line => line.split(' ').slice(0, 2).join(' ')), [
    `${did('a')} status=active`, `${did('b')} status=pending`, `${did('c')} status=takeover-running`, `${did('d')} status=taken-over`, `${did('e')} status=taken-over`,
  ])
  assert.match(lines[0], /confirmed=2026-12-01T00:00:00\.000Z .*failedChecks=3 lastError="The Space references more than 100 blobs"$/)
  assert.match(lines[2], /step=public$/)
  assert.match(lines[3], /chatsWaiting=12$/)
  assert(!lines[4].includes('chatsWaiting'))
  assert(!result.stdout.includes('secret'))
})
