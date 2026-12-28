import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { generateInstance, sharedHomeSettings, parseEnv, partnerEntry, productionSettings, readInstance, renderEnv, signJwt, slugOf, token, validateAppId, validateLook, validatePort, writeInstance } from './lib.mjs'
const here = path.dirname(fileURLToPath(import.meta.url))

const instance = (withHome) => generateInstance({ name: 'Cherry Seed', slug: 'cherry-seed', appId: 'cherry-seed', appPort: 3000, apiPort: 54321, withHome })

test('a name becomes a slug the project, hosts and state directory can use', () => {
  assert.equal(slugOf('Cherry Seed'), 'cherry-seed')
  assert.equal(slugOf('  My  Second_Seed!! '), 'my-second-seed')
  assert.equal(slugOf('a'.repeat(50)).length, 30)
  assert.equal(slugOf('../x/..'), 'x')
  assert.throws(() => slugOf('9 lives'), /--name/)
  assert.throws(() => slugOf('../..'), /--name/)
})

test('app ids and ports follow the authority service and the unprivileged range', () => {
  assert.equal(validateAppId('second-seed'), 'second-seed')
  for (const bad of ['A', 'x', '1abc', 'has space', 'a'.repeat(42)]) assert.throws(() => validateAppId(bad))
  assert.equal(validatePort('3000', '--port'), 3000)
  for (const bad of ['80', '70000', 'x', '3000.5']) assert.throws(() => validatePort(bad, '--port'))
})

test('every preset file declares the id its file name gives it (the app keys presets by that id)', () => {
  const dir = path.join(here, '..', '..', 'apps', 'cherry-seed', 'src', 'config', 'presets')
  const files = fs.readdirSync(dir).filter((file) => file.endsWith('.ts'))
  assert.ok(files.length > 0)
  for (const file of files) {
    const id = /^\s*id:\s*"([^"]+)"/m.exec(fs.readFileSync(path.join(dir, file), 'utf8'))?.[1]
    assert.equal(id, file.slice(0, -3), `${file} declares id ${id}`)
  }
})

test('the look is one of the presets the app ships', () => {
  assert.equal(validateLook('harbour'), 'harbour')
  assert.throws(() => validateLook('neon'), /--look must be one of: .*cherry-seed/)
  assert.equal(instance(false).CS_LOOK, 'cherry-seed')
})

test('the anon and service keys verify against the instance JWT secret and carry their role', () => {
  const values = instance(false)
  for (const [key, role] of [['ANON_KEY', 'anon'], ['SERVICE_ROLE_KEY', 'service_role']]) {
    const [head, body, signature] = values[key].split('.')
    assert.equal(createHmac('sha256', values.JWT_SECRET).update(`${head}.${body}`).digest('base64url'), signature)
    assert.equal(JSON.parse(Buffer.from(body, 'base64url')).role, role)
  }
  assert.ok(values.JWT_SECRET.length >= 32)
  assert.notEqual(signJwt('anon', 'a'.repeat(32), 1), signJwt('anon', 'b'.repeat(32), 1))
})

test('home settings exist only with a home, and the tokens fit what the functions validate', () => {
  assert.equal(instance(false).CS_FEED_TOKEN, undefined)
  const values = instance(true)
  for (const name of ['CS_FEED_TOKEN', 'CS_WEBHOOK_TOKEN']) assert.match(values[name], /^[A-Za-z0-9._~-]{32,}$/)
  const jwk = JSON.parse(values.CS_APP_JWK)
  assert.deepEqual([jwk.kty, jwk.crv, typeof jwk.d, typeof jwk.kid], ['EC', 'P-256', 'string', 'string'])
  assert.equal(JSON.parse(values.CS_APP_PUBLIC_JWK).d, undefined)
  assert.notEqual(token(), token())
  const settings = sharedHomeSettings(values, { slug: values.CS_SLUG, port: '9443', spaceUri: 'at:space/did:plc:abcdefghijklmnopqrstuvwx/com.opendatingprotocol.datingSpace/main' })
  const home = JSON.parse(settings.CS_HOMES).homes[0]
  assert.equal(home.pdsUrl, 'https://pds.cherry-seed.localhost:9443')
  assert.equal(home.accountsUrl, 'https://accounts.cherry-seed.localhost:9443')
  assert.equal(home.handleDomain, 'pds.cherry-seed.odp.test')
  assert.deepEqual(home.appJwk, JSON.parse(values.CS_APP_JWK))
  assert.equal(settings.CS_LAB_MODE, 'true')
})

test('apps sharing one home point at that home, with their own key', () => {
  const values = instance(true)
  const space = 'at:space/did:plc:abcdefghijklmnopqrstuvwx/com.opendatingprotocol.datingSpace/main'
  const shared = sharedHomeSettings(values, { slug: 'kept-home', port: '9444', spaceUri: space })
  const home = JSON.parse(shared.CS_HOMES).homes[0]
  assert.equal(home.pdsUrl, 'https://pds.kept-home.localhost:9444')
  assert.equal(home.accountsUrl, 'https://accounts.kept-home.localhost:9444')
  assert.equal(home.handleDomain, 'pds.kept-home.odp.test')
  assert.deepEqual(home.appJwk, JSON.parse(values.CS_APP_JWK))
})

test('the env file round-trips, is private, and is never replaced', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cs-lib-')), 'state')
  const values = instance(true)
  writeInstance(dir, values)
  assert.deepEqual(readInstance(dir), values)
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700)
  assert.equal(fs.statSync(path.join(dir, 'instance.env')).mode & 0o777, 0o600)
  assert.throws(() => writeInstance(dir, values), /EEXIST/)
  assert.deepEqual(parseEnv(renderEnv({ A: 'x=y z' })), { A: 'x=y z' })
  assert.throws(() => renderEnv({ A: 'two\nlines' }), /cannot be written/)
  assert.deepEqual(parseEnv(renderEnv({ A: "it's" })), { A: "it's" })
  fs.rmSync(path.dirname(dir), { recursive: true })
})

test('a production instance gets public addresses, mail and a home, and keeps every secret', () => {
  const values = instance(true)
  const settings = productionSettings(values, {
    domain: 'dates.example.org', smtpUrl: 'smtps://mailer%40example.org:p%40ss@smtp.example.org:465/', emailFrom: 'no-reply@example.org',
    home: { name: 'Home', pdsHost: 'pds.example.org', accountsHost: 'accounts.example.org', spaceUri: 'at:space/did:plc:x/y/main' },
  })
  assert.equal(settings.CS_APP_URL, 'https://dates.example.org')
  assert.equal(settings.CS_API_URL, 'https://api.dates.example.org')
  assert.deepEqual([settings.CS_SMTP_HOST, settings.CS_SMTP_PORT, settings.CS_SMTP_USER, settings.CS_SMTP_PASS], ['smtp.example.org', '465', 'mailer@example.org', 'p@ss'])
  assert.match(settings.CS_FEED_TOKEN, /^odp_[A-Za-z0-9_-]{40,}$/)
  assert.equal(settings.CS_CHAT_COPIES_KEY, values.CS_CHAT_COPIES_KEY)
  assert.equal(JSON.parse(settings.CS_HOMES).homes[0].accountsUrl, 'https://accounts.example.org')
  assert.equal(Object.keys(settings).some((key) => ['JWT_SECRET', 'POSTGRES_PASSWORD', 'SERVICE_ROLE_KEY', 'CS_APP_JWK'].includes(key)), false)
  const again = productionSettings({ ...values, ...settings }, { domain: 'dates.example.org', smtpUrl: 'smtps://u:p@h:465/', emailFrom: 'a@example.org' })
  assert.equal(again.CS_FEED_TOKEN, settings.CS_FEED_TOKEN)
  assert.throws(() => productionSettings(values, { domain: 'd.example.org', smtpUrl: 'http://x/', emailFrom: 'a@b.co' }), /ODP_SMTP_URL/)
})

test('production adds the chat copy key for an existing instance and keeps it on rerun', () => {
  const args = { domain: 'd.example.org', smtpUrl: 'smtps://u:p@h:465/', emailFrom: 'a@example.org' }
  const values = instance(true)
  delete values.CS_CHAT_COPIES_KEY
  const settings = productionSettings(values, args)
  assert.match(settings.CS_CHAT_COPIES_KEY, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(productionSettings({ ...values, ...settings }, args).CS_CHAT_COPIES_KEY, settings.CS_CHAT_COPIES_KEY)
})

test('sign-ups need mail confirmation unless the test switch is given', () => {
  const args = { domain: 'd.example.test', smtpUrl: 'smtps://u:p@h:465/', emailFrom: 'a@example.org' }
  const values = instance(true)
  assert.equal(productionSettings(values, args).CS_MAILER_AUTOCONFIRM, 'false')
  assert.equal(productionSettings(values, { ...args, noEmailConfirm: true }).CS_MAILER_AUTOCONFIRM, 'true')
})

test("the home's entry for the app uses the supabase adapter with the app's public addresses", () => {
  const values = { ...instance(true), ...productionSettings(instance(true), { domain: 'dates.example.org', smtpUrl: 'smtps://u:p@h:465/', emailFrom: 'a@example.org' }) }
  const entry = partnerEntry(values)
  assert.equal(entry.type, 'supabase-adult')
  assert.equal(entry.url, 'https://api.dates.example.org')
  assert.equal(entry.origin, 'https://dates.example.org')
  assert.equal(entry.webhook.url, 'https://api.dates.example.org/functions/v1/odp-bind')
})

const cli = (args, env = {}) => spawnSync(process.execPath, [path.join(here, 'lib.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, ODP_SMTP_URL: '', ...env } })

function withState(run) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-lib-'))
  try {
    writeInstance(tmp, instance(true))
    run(tmp)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

test('partner keeps the apps already in the home file and writes it private', () => {
  withState((dir) => {
    const current = path.join(dir, 'current.json')
    const out = path.join(dir, 'partners.json')
    fs.writeFileSync(current, JSON.stringify({ other: { type: 'x' } }))
    const result = cli(['partner', dir, out, current])
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(out, 'utf8'))).sort(), ['cherry-seed', 'other'])
    assert.equal(fs.statSync(out).mode & 0o777, 0o600)
  })
})

test('partner never brings back an app the home no longer lists', () => {
  withState((dir) => {
    const installed = path.join(dir, 'installed.json')
    const out = path.join(dir, 'partners.json')
    fs.writeFileSync(installed, JSON.stringify({ kept: { type: 'x' }, removed: { type: 'x' } }))
    assert.equal(cli(['partner', dir, out, installed]).status, 0)
    const written = JSON.parse(fs.readFileSync(out, 'utf8'))
    delete written.removed
    fs.writeFileSync(installed, JSON.stringify(written))
    assert.equal(cli(['partner', dir, out, installed]).status, 0)
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(out, 'utf8'))).sort(), ['cherry-seed', 'kept'])
  })
})

test('production takes the mail account from ODP_SMTP_URL and refuses it on the command line', () => {
  withState((dir) => {
    const args = ['production', dir, '--domain', 'd.example.org', '--email-from', 'a@example.org']
    const ok = cli(args, { ODP_SMTP_URL: 'smtps://u:p%40ss@mail.example.org:465/' })
    assert.equal(ok.status, 0, ok.stderr)
    assert.equal(readInstance(dir).CS_SMTP_PASS, 'p@ss')
    assert.match(cli([...args, '--smtp-url', 'smtps://u:p@h/']).stderr, /ODP_SMTP_URL/)
    assert.match(cli(args).stderr, /ODP_SMTP_URL/)
    assert.equal(readInstance(dir).CS_MAILER_AUTOCONFIRM, 'false')
    const switched = cli([...args, '--no-email-confirm'], { ODP_SMTP_URL: 'smtps://u:p@mail.example.org:465/' })
    assert.equal(switched.status, 0, switched.stderr)
    assert.equal(readInstance(dir).CS_MAILER_AUTOCONFIRM, 'true')
  })
})

test('the app gets the key that lifts its home\'s sign-in limits, from the environment only', () => {
  withState((dir) => {
    const args = ['production', dir, '--domain', 'd.example.org', '--email-from', 'a@example.org', '--home-name', 'Home',
      '--home-pds-host', 'pds.example.org', '--home-accounts-host', 'accounts.example.org', '--space-uri', 'at:space/did:plc:x/y/main']
    const mail = { ODP_SMTP_URL: 'smtps://u:p@mail.example.org:465/' }
    const home = () => JSON.parse(readInstance(dir).CS_HOMES).homes[0]
    const key = 'a'.repeat(64)
    assert.equal(cli(args, { ...mail, ODP_HOME_RATE_LIMIT_KEY: key }).status, 0)
    assert.equal(home().rateLimitKey, key)
    // A home that has no key gets none, so the app's own check of its settings does not stop it.
    assert.equal(cli(args, { ...mail, ODP_HOME_RATE_LIMIT_KEY: '' }).status, 0)
    assert.equal('rateLimitKey' in home(), false)
    for (const unusable of ['mine', `${key} `, `${key}\r`, `${key}\n${key}`]) {
      const refused = cli(args, { ...mail, ODP_HOME_RATE_LIMIT_KEY: unusable })
      assert.equal(refused.status, 1)
      assert.match(refused.stderr, /at least 32 characters/)
      assert.equal(refused.stderr.includes(key), false)
      assert.equal('rateLimitKey' in home(), false)
    }
    assert.match(cli([...args, '--home-rate-limit-key', key], mail).stderr, /ODP_HOME_RATE_LIMIT_KEY/)
  })
})

test('endpoint projections use the instance env codec without exposing other settings', () => {
  withState((dir) => {
    const settings = readInstance(dir)
    fs.appendFileSync(path.join(dir, 'instance.env'), "# My local instance\n  # Reserved ports\r\n  \n")
    const result = cli(['endpoints', dir])
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), {
      name: settings.CS_NAME, appUrl: settings.CS_APP_URL, apiUrl: settings.CS_API_URL,
      appPort: 3000, apiPort: 54321, homePort: 9443,
    })
    assert.equal(cli(['endpoints', dir, 'ports']).stdout, '3000\n54321\n9443\n')
    assert.equal(cli(['endpoints', dir, 'app-url']).stdout.trim(), settings.CS_APP_URL)
    assert.deepEqual(cli(['setting-keys', dir]).stdout.trim().split('\n'), Object.keys(settings))
    fs.appendFileSync(path.join(dir, 'instance.env'), "CS_APP_PORT='0'\n")
    assert.match(cli(['endpoints', dir, 'ports']).stderr, /CS_APP_PORT must be a port/)
    fs.appendFileSync(path.join(dir, 'instance.env'), "invalid=setting\n")
    assert.match(cli(['endpoints', dir, 'ports']).stderr, /expected format/)
  })
})
