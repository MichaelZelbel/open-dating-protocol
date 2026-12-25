import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { appSettingsReader, feedTokenPolicy, loadApps, notifyWebhooks, originPolicy, readPartnersFile } from './apps-config.mjs'

const quiet = () => {}
const file = partners => JSON.stringify(partners)
const supabase = (origin, extra = {}) => ({ type: 'supabase-adult', name: 'App', origin, url: 'https://db.example.net', publicKey: 'pk', serviceKey: 'sk', ...extra })
const http = (origin, extra = {}) => ({ type: 'http-adult', name: 'Other', origin, verifyUrl: 'https://b.example.net/verify', secret: 'shh', ...extra })
const jwk = kid => ({ kty: 'EC', crv: 'P-256', x: 'x', y: 'y', kid })
const two = () => ({
  alpha: supabase('https://alpha.example.net', { profilePublicJwk: jwk('a'), webhook: { url: 'https://alpha.example.net/hook', token: 'alpha-token' } }),
  beta: http('https://beta.example.net', { profilePublicJwk: jwk('b'), webhook: { url: 'https://beta.example.net/hook', token: 'beta-token' } }),
})

test('two apps from a partners file keep their own origin, key, adapter and webhook', () => {
  const { partners, webhooks } = loadApps({ env: {}, partnersJson: file(two()), warn: quiet })
  assert.equal(partners.alpha.origin, 'https://alpha.example.net')
  assert.equal(partners.beta.origin, 'https://beta.example.net')
  assert.equal(partners.alpha.profilePublicJwk.kid, 'a')
  assert.equal(partners.beta.profilePublicJwk.kid, 'b')
  assert.deepEqual(webhooks, { alpha: { url: 'https://alpha.example.net/hook', token: 'alpha-token' }, beta: { url: 'https://beta.example.net/hook', token: 'beta-token' } })
})

test('the shipped example loads', () => {
  const partnersJson = fs.readFileSync(new URL('../self-host/partners.example.json', import.meta.url), 'utf8')
  assert.deepEqual(Object.keys(loadApps({ env: {}, partnersJson }).partners), ['first-client', 'second-client'])
})

test('a browser origin works only for the app it names', () => {
  const { partners } = loadApps({ env: {}, partnersJson: file(two()) })
  assert.deepEqual(originPolicy(partners, null, 'alpha', 'https://alpha.example.net'), { allowOrigin: 'https://alpha.example.net', mismatch: false })
  assert.deepEqual(originPolicy(partners, null, 'beta', 'https://alpha.example.net'), { allowOrigin: undefined, mismatch: true })
  assert.deepEqual(originPolicy(partners, null, 'alpha', undefined), { allowOrigin: undefined, mismatch: false })
  assert.deepEqual(originPolicy(partners, null, undefined, 'https://beta.example.net'), { allowOrigin: 'https://beta.example.net', mismatch: false })
  assert.deepEqual(originPolicy(partners, 'alpha', undefined, 'https://beta.example.net'), { allowOrigin: 'https://beta.example.net', mismatch: true })
  assert.deepEqual(originPolicy(partners, null, undefined, 'https://evil.example.net'), { allowOrigin: undefined, mismatch: false })
})

test('each webhook uses its own token and a failing one does not stop the others', async () => {
  const { webhooks } = loadApps({ env: {}, partnersJson: file({ ...two(), gamma: http('https://gamma.example.net') }) })
  const calls = []
  const logs = []
  const fetchImpl = async (url, init) => {
    assert.equal(init.redirect, 'error')
    calls.push([url, init.headers.authorization])
    if (url.startsWith('https://alpha')) throw new Error('boom alpha-token')
    return { ok: true }
  }
  await notifyWebhooks(webhooks, { fetchImpl, log: (...args) => logs.push(args.join(' ')) })
  assert.deepEqual(calls.sort(), [['https://alpha.example.net/hook', 'Bearer alpha-token'], ['https://beta.example.net/hook', 'Bearer beta-token']])
  assert.equal(logs.length, 1)
  assert.match(logs[0], /alpha/)
  assert.doesNotMatch(logs[0], /token/)
  const bad = []
  await notifyWebhooks(webhooks, { fetchImpl: async () => ({ ok: false, status: 500 }), log: (...a) => bad.push(a.join(' ')) })
  assert.equal(bad.length, 2)
  assert.ok(bad.every(line => /HTTP 500/.test(line) && !/token/.test(line)))
})

test('the default app follows the rules', () => {
  const env = { ODP_HOME_APP_ID: 'beta' }
  assert.equal(loadApps({ env, partnersJson: file(two()) }).defaultAppId, 'beta')
  assert.equal(loadApps({ env: {}, partnersJson: file({ alpha: two().alpha }) }).defaultAppId, 'alpha')
  assert.equal(loadApps({ env: {}, partnersJson: file(two()) }).defaultAppId, null)
  assert.equal(loadApps({ env: {}, partnersJson: file({ ...two(), cherishly: supabase('https://cherishly.love') }) }).defaultAppId, 'cherishly')
  assert.throws(() => loadApps({ env: { ODP_HOME_APP_ID: 'Bad Id' }, partnersJson: file(two()) }), /home app ID/)
})

const oldEnv = {
  ODP_CHERISHLY_SUPABASE_URL: 'https://db.example.net', ODP_CHERISHLY_SUPABASE_PUBLIC_KEY: 'pk', ODP_CHERISHLY_SUPABASE_SERVICE_KEY: 'sk',
}

test('the old names alone give exactly the app a home had before', () => {
  const result = loadApps({ env: oldEnv })
  assert.deepEqual(result.partners, { cherishly: { type: 'supabase-adult', name: 'Cherishly', origin: 'https://cherishly.love', url: 'https://db.example.net', publicKey: 'pk', serviceKey: 'sk' } })
  assert.equal(result.defaultAppId, 'cherishly')
  assert.deepEqual(result.webhooks, {})
  const full = loadApps({ env: { ...oldEnv, ODP_CHERISHLY_ORIGIN: 'https://o.example.net', ODP_CHERISHLY_WEBHOOK_URL: 'https://w.example.net', ODP_CHERISHLY_WEBHOOK_TOKEN: 't', ODP_CHERISHLY_APP_PUBLIC_JWK: JSON.stringify(jwk('c')) } })
  assert.equal(full.partners.cherishly.origin, 'https://o.example.net')
  assert.deepEqual(full.webhooks, { cherishly: { url: 'https://w.example.net', token: 't' } })
  assert.equal(full.partners.cherishly.profilePublicJwk.kid, 'c')
})

test('new names win over old names field by field', () => {
  const env = { ...oldEnv, ODP_APP_ID: 'solo', ODP_APP_NAME: 'Solo', ODP_APP_ORIGIN: 'https://solo.example.net', ODP_APP_SUPABASE_URL: 'https://new.example.net', ODP_CHERISHLY_ORIGIN: 'https://old.example.net' }
  const { partners, defaultAppId } = loadApps({ env })
  assert.deepEqual(partners, { solo: { type: 'supabase-adult', name: 'Solo', origin: 'https://solo.example.net', url: 'https://new.example.net', publicKey: 'pk', serviceKey: 'sk' } })
  assert.equal(defaultAppId, 'solo')
})

test('no app at all is refused', () => {
  assert.throws(() => loadApps({ env: {} }), /No app is configured/)
})

test('environment settings overlay the home app of a partners file', () => {
  const env = { ODP_APP_ID: 'alpha', ODP_APP_PUBLIC_JWK: JSON.stringify(jwk('env')), ODP_APP_WEBHOOK_URL: 'https://env.example.net', ODP_APP_WEBHOOK_TOKEN: 'env-token' }
  const { partners } = loadApps({ env, partnersJson: file(two()) })
  assert.equal(partners.alpha.profilePublicJwk.kid, 'env')
  assert.equal(partners.alpha.webhook.token, 'alpha-token')
  assert.equal(partners.beta.profilePublicJwk.kid, 'b')
  const warnings = []
  loadApps({ env: { ODP_APP_ID: 'missing', ODP_APP_WEBHOOK_URL: 'https://env.example.net', ODP_APP_WEBHOOK_TOKEN: 'env-token' }, partnersJson: file(two()), warn: m => warnings.push(m) })
  assert.equal(warnings.length, 1)
  assert.doesNotMatch(warnings[0], /env-token/)
})

test('errors never repeat file or setting contents', () => {
  assert.throws(() => loadApps({ env: {}, partnersJson: '{"alpha": "super-secret-key"' }), error => error.message === 'The partners file is not valid JSON')
  assert.throws(() => loadApps({ env: { ODP_CHERISHLY_APP_PUBLIC_JWK: '{secret' , ...oldEnv } }), error => !/secret/.test(error.message))
  assert.throws(() => loadApps({ env: {}, partnersJson: file({ alpha: supabase('http://insecure.example.net', { serviceKey: 'leak-me' }) }) }), error => /alpha/.test(error.message) && !/leak-me/.test(error.message))
  assert.throws(() => loadApps({ env: {}, partnersJson: file({ alpha: supabase('https://a.example.net', { webhook: { url: 'https://h', token: '' } }) }) }), /alpha webhook/)
  assert.throws(() => loadApps({ env: {}, partnersJson: file({ alpha: supabase('https://a.example.net', { webhook: { url: 'http://h.example.net', token: 't' } }) }) }), /alpha webhook/)
})

test('a feed token serves only its own app, and only while that app is in the partners file', () => {
  const { partners } = loadApps({ env: {}, partnersJson: file(two()), warn: quiet })
  assert.equal(feedTokenPolicy(partners, 'alpha', undefined).allowed, true)
  assert.equal(feedTokenPolicy(partners, 'alpha', 'alpha').allowed, true)
  assert.equal(feedTokenPolicy(partners, 'alpha', 'beta').allowed, false)
  assert.equal(feedTokenPolicy(partners, 'alpha', '').allowed, false)
  const { partners: afterRemoval } = loadApps({ env: {}, partnersJson: file({ beta: two().beta }), warn: quiet })
  assert.equal(feedTokenPolicy(afterRemoval, 'alpha', undefined).allowed, false)
  assert.equal(feedTokenPolicy(afterRemoval, 'beta', undefined).allowed, true)
  assert.equal(feedTokenPolicy(partners, 'constructor', undefined).allowed, false)
})

test('an explicit partners path that is missing stops the service; an unset one keeps the environment mode', () => {
  const withError = code => ({ readFileSync: () => { throw Object.assign(new Error(), { code }) } })
  assert.throws(() => readPartnersFile({ file: '/secret/place.json', explicit: true, fs: withError('ENOENT') }), (error) => error.message === 'The partners file is not there')
  assert.equal(readPartnersFile({ file: '/x', explicit: false, fs: withError('ENOENT') }), undefined)
  assert.throws(() => readPartnersFile({ file: '/x', explicit: false, fs: withError('EACCES') }), { code: 'EACCES' })
  assert.equal(readPartnersFile({ file: '/x', explicit: true, fs: { readFileSync: () => '{}' } }), '{}')
})

test('the environment does not bring back an app the partners file no longer lists', () => {
  const env = { ODP_APP_ID: 'alpha', ODP_APP_ORIGIN: 'https://alpha.example.net', ODP_APP_SUPABASE_URL: 'https://db.example.net', ODP_APP_SUPABASE_PUBLIC_KEY: 'pk', ODP_APP_SUPABASE_SERVICE_KEY: 'sk' }
  const { partners } = loadApps({ env, partnersJson: file({ beta: two().beta }), warn: quiet })
  assert.deepEqual(Object.keys(partners), ['beta'])
  assert.equal(feedTokenPolicy(partners, 'alpha', undefined).allowed, false)
  assert.deepEqual(Object.keys(loadApps({ env, partnersJson: undefined }).partners), ['alpha'])
})

test('once the service uses a partners file it requires that file on later reads', () => {
  let contents
  const fs = { readFileSync() {
    if (contents === undefined) throw Object.assign(new Error(), { code: 'ENOENT' })
    return contents
  } }
  const readApps = appSettingsReader({ env: oldEnv, file: '/partners.json', fs })
  assert.deepEqual(Object.keys(readApps().partners), ['cherishly'])
  contents = file({ beta: two().beta })
  assert.deepEqual(Object.keys(readApps().partners), ['beta'])
  contents = undefined
  assert.throws(readApps, /The partners file is not there/)
  contents = '{}'
  assert.deepEqual(Object.keys(readApps().partners), [])
})
