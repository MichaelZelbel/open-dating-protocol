import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadConfig } from './config.mjs'
import { newAttestationKey } from './space-read.mjs'

function configFixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'odp-standby-config-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  return {
    file: path.join(directory, 'attestation-key.json'),
    env: {
      ODP_STANDBY_DATA: directory,
      ODP_STANDBY_PDS_URL: 'http://127.0.0.1:31338',
      ODP_STANDBY_PUBLIC_PDS_URL: 'https://pds.standby.example',
      ODP_STANDBY_ACCOUNTS_ORIGIN: 'https://accounts.standby.example',
      ODP_STANDBY_KEY_SECRET: 'example standby secret for tests',
      PDS_ADMIN_PASSWORD: 'example password for tests',
    },
  }
}

test('upgrading a standby preserves its attestation identity and wraps the old private key', t => {
  const { env, file } = configFixture(t)
  const legacy = newAttestationKey('original-key')
  fs.writeFileSync(file, JSON.stringify(legacy), { mode: 0o600 })

  assert.deepEqual(loadConfig(env).attestationKey, legacy)
  assert.deepEqual(loadConfig(env).attestationKey, legacy)
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.match(stored.wrapped, /^v1:/)
  assert.equal(stored.privateJwk, undefined)
  assert.throws(() => loadConfig({ ...env, ODP_STANDBY_KEY_SECRET: 'different test secret' }))
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
})

test('only the service creates the attestation key and both service starts use the same key', t => {
  const { env, file } = configFixture(t)
  assert.equal(loadConfig(env, { admin: true }).attestationKey, undefined)
  assert.equal(fs.existsSync(file), false)
  const first = loadConfig(env).attestationKey
  assert.equal(typeof first.privateJwk.d, 'string')
  assert.deepEqual(loadConfig(env).attestationKey, first)
})

test('the rate limit key of the own PDS is optional, only for the operator command, and never repeated in an error', t => {
  const { env } = configFixture(t)
  assert.equal(loadConfig(env, { admin: true }).pdsRateLimitBypassKey, undefined)
  assert.equal(loadConfig({ ...env, ODP_PDS_RATE_LIMIT_BYPASS_KEY: '' }, { admin: true }).pdsRateLimitBypassKey, undefined)
  const withKey = { ...env, ODP_PDS_RATE_LIMIT_BYPASS_KEY: 'example-key' }
  assert.equal(loadConfig(withKey, { admin: true }).pdsRateLimitBypassKey, 'example-key')
  assert.equal(loadConfig(withKey).pdsRateLimitBypassKey, undefined)
  assert.throws(() => loadConfig({ ...env, ODP_PDS_RATE_LIMIT_BYPASS_KEY: 'two words' }, { admin: true }), error => /ODP_PDS_RATE_LIMIT_BYPASS_KEY/.test(error.message) && !error.message.includes('two words'))
})
