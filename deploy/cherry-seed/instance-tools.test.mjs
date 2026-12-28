import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { changePorts, redactSecrets } from './instance-tools.mjs'
import { generateInstance, readInstance, writeInstance } from './lib.mjs'

const made = (withHome) => generateInstance({ name: 'Port Test', slug: 'port-test', appId: 'port-test', appPort: 3000, apiPort: 54321, homePort: 9443, withHome })

test('new ports change the saved ports and the addresses that follow from them', () => {
  const values = made(true)
  const next = changePorts(values, { port: '3010', apiPort: '54400', homePort: '9500' })
  assert.deepEqual([next.CS_APP_PORT, next.CS_API_PORT, next.CS_HOME_PORT], ['3010', '54400', '9500'])
  assert.equal(next.CS_APP_URL, 'http://localhost:3010')
  assert.equal(next.CS_API_URL, 'http://api.port-test.localhost:54400')
  assert.equal(next.POSTGRES_PASSWORD, values.POSTGRES_PASSWORD)
  // Only what was asked for changes.
  const onlyApp = changePorts(values, { port: '3011' })
  assert.equal(onlyApp.CS_API_PORT, '54321')
  assert.equal(onlyApp.CS_API_URL, values.CS_API_URL)
})

test('a home port needs a home, and a port must be a port; a server instance keeps its public addresses', () => {
  assert.throws(() => changePorts(made(false), { homePort: '9500' }), /--home-port needs an instance with a home/)
  assert.throws(() => changePorts(made(false), { port: '80' }), /--port must be a port/)
  const server = { ...made(true), CS_APP_URL: 'https://dates.example.test', CS_API_URL: 'https://api.dates.example.test' }
  const next = changePorts(server, { port: '3010', apiPort: '54400' })
  assert.equal(next.CS_APP_URL, 'https://dates.example.test')
  assert.equal(next.CS_API_URL, 'https://api.dates.example.test')
})

test('set-ports rewrites the env file of a stopped instance, which keeps its mode', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-ports-'))
  try {
    writeInstance(dir, made(false))
    const result = spawnSync(process.execPath, [path.join(import.meta.dirname, 'instance-tools.mjs'), 'set-ports', dir, '--port', '3333', '--api-port', '54999'], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    const values = readInstance(dir)
    assert.deepEqual([values.CS_APP_PORT, values.CS_API_PORT, values.CS_APP_URL], ['3333', '54999', 'http://localhost:3333'])
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'instance.env')).mode & 0o777, 0o600)
    const bad = spawnSync(process.execPath, [path.join(import.meta.dirname, 'instance-tools.mjs'), 'set-ports', dir, '--home-port', '9500'], { encoding: 'utf8' })
    assert.equal(bad.status, 1)
    assert.match(bad.stderr, /needs an instance with a home/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('log text loses every secret of the instance and the password of a URL, and keeps the rest', () => {
  const values = made(true)
  const text = [
    `connecting postgres://supabase_auth_admin:${values.POSTGRES_PASSWORD}@db:5432/postgres`,
    `jwt ${values.JWT_SECRET} and key ${values.SERVICE_ROLE_KEY}`,
    `token ${values.CS_FEED_TOKEN}`,
    'redis://user:somepassword@cache:6379 failed',
    'port 5432 refused connection',
  ].join('\n')
  const clean = redactSecrets(text, values)
  for (const secret of [values.POSTGRES_PASSWORD, values.JWT_SECRET, values.SERVICE_ROLE_KEY, values.CS_FEED_TOKEN, 'somepassword']) assert.ok(!clean.includes(secret), secret.slice(0, 6))
  assert.match(clean, /postgres:\/\/supabase_auth_admin:<hidden>@db:5432/)
  assert.match(clean, /port 5432 refused connection/)
})
