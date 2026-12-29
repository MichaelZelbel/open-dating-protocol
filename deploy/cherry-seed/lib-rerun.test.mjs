// A second installer run changes the instance (ports, look, name), refuses a changed app id, and the env file
// holds an apostrophe in a value that Docker Compose reads back exactly.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { generateInstance, parseEnv, productionSettings, readInstance, renderEnv, writeInstance } from './lib.mjs'

const instance = (extra = {}) => ({ ...generateInstance({ name: 'Cherry Seed', slug: 'cherry-seed', appId: 'cherry-seed', appPort: 3000, apiPort: 54321, withHome: true }), ...extra })
const args = { domain: 'dates.example.org', smtpUrl: 'smtps://u:p@h.example.org:465/', emailFrom: 'a@example.org' }
const cli = (argv, env = {}) => spawnSync(process.execPath, [fileURLToPath(new URL('./lib.mjs', import.meta.url)), ...argv], { encoding: 'utf8', env: { ...process.env, ODP_SMTP_URL: 'smtps://u:p@h.example.org:465/', ...env } })

test('a second run applies new ports, look and name to the instance, and keeps every secret', () => {
  const values = instance()
  const settings = productionSettings(values, { ...args, name: 'Cherry  Seed!', appPort: '3100', apiPort: '54400', look: 'harbour' })
  assert.deepEqual([settings.CS_APP_PORT, settings.CS_API_PORT, settings.CS_LOOK, settings.CS_NAME], ['3100', '54400', 'harbour', 'Cherry  Seed!'])
  assert.equal(settings.JWT_SECRET, undefined)
  // Without the answers, the file's own stay as they are.
  const same = productionSettings(values, args)
  assert.equal('CS_APP_PORT' in same || 'CS_LOOK' in same || 'CS_NAME' in same, false)
})

test('the ports of a second run must be valid and different', () => {
  const values = instance()
  assert.throws(() => productionSettings(values, { ...args, appPort: '80' }), /--app-port must be a port/)
  assert.throws(() => productionSettings(values, { ...args, apiPort: '3000' }), /two different ports/)
  assert.throws(() => productionSettings(values, { ...args, look: 'neon' }), /--look must be one of/)
})

test('a changed app id is refused with a sentence that says what to do', () => {
  const values = instance()
  assert.doesNotThrow(() => productionSettings(values, { ...args, appId: 'cherry-seed' }))
  assert.throws(() => productionSettings(values, { ...args, appId: 'other-id' }), /already has the id "cherry-seed" at its home.*cannot change to "other-id".*--app-id cherry-seed/s)
})

test('production on the command line applies them, and leaves the file alone when the id is refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-rerun-'))
  try {
    writeInstance(dir, instance())
    const base = ['production', dir, '--domain', 'dates.example.org', '--email-from', 'a@example.org']
    const refused = cli([...base, '--app-id', 'other-id'])
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /cannot change to "other-id"/)
    assert.equal(readInstance(dir).CS_APP_PORT, '3000')
    const ok = cli([...base, '--app-id', 'cherry-seed', '--app-port', '3100', '--api-port', '54400', '--look', 'meadow', '--name', 'Cherry Seed'])
    assert.equal(ok.status, 0, ok.stderr)
    const after = readInstance(dir)
    assert.deepEqual([after.CS_APP_PORT, after.CS_API_PORT, after.CS_LOOK], ['3100', '54400', 'meadow'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('an apostrophe in the name or the mail password is written, read back and kept through a second run', () => {
  const tricky = ["Anna's Dates", "it's \\ \"q\" $HOME $$ ${X}", 'ends with a backslash \\', "'", '']
  for (const value of tricky) assert.deepEqual(parseEnv(renderEnv({ CS_NAME: value })), { CS_NAME: value }, value)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-apostrophe-'))
  try {
    writeInstance(dir, instance({ CS_NAME: "Anna's Dates" }))
    const run = cli(['production', dir, '--domain', 'dates.example.org', '--email-from', 'a@example.org', '--name', "Anna's Dates"],
      { ODP_SMTP_URL: 'smtps://mailer:p%27ss%5Cw%24rd@smtp.example.org:465/' })
    assert.equal(run.status, 0, run.stderr)
    const after = readInstance(dir)
    assert.equal(after.CS_NAME, "Anna's Dates")
    assert.equal(after.CS_SMTP_PASS, "p'ss\\w$rd")
    assert.equal(fs.statSync(path.join(dir, 'instance.env')).size > 0, true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('values without an apostrophe keep the single-quoted form every shell reader expects', () => {
  const text = renderEnv({ ANON_KEY: 'a.b.c', CS_HOMES: '{"a":"b\\"c"}', CS_NAME: "Anna's" })
  assert.match(text, /^ANON_KEY='a\.b\.c'$/m)
  assert.match(text, /^CS_HOMES='\{"a":"b\\"c"\}'$/m)
  assert.match(text, /^CS_NAME="Anna's"$/m)
})

const compose = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' })
test('Docker Compose reads the same values back from the env file', { skip: compose.status === 0 ? false : 'docker compose is not installed' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-compose-'))
  try {
    const values = { CS_NAME: "Anna's \\ \"q\" $HOME $$ ${X}", CS_SMTP_PASS: "p'ss\\", CS_HOMES: JSON.stringify({ name: "Anna's \"home\"" }), CS_PLAIN: 'a $HOME b' }
    fs.writeFileSync(path.join(dir, 'env'), renderEnv(values))
    fs.writeFileSync(path.join(dir, 'compose.yaml'), `services:\n  x:\n    image: scratch\n    environment:\n${Object.keys(values).map((key) => `      ${key}: \${${key}}`).join('\n')}\n`)
    const result = spawnSync('docker', ['compose', '--env-file', 'env', 'config', '--format', 'json'], { cwd: dir, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    // `config` prints every literal dollar sign as two; read that back.
    const printed = Object.fromEntries(Object.entries(JSON.parse(result.stdout).services.x.environment).map(([key, value]) => [key, value.replaceAll('$$', '$')]))
    assert.deepEqual(printed, values)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the contact address reaches the app, and a call without one keeps the saved one', () => {
  const values = generateInstance({ name: 'Cherry Seed', slug: 'cherry-seed', appId: 'cherry-seed', appPort: 3000, apiPort: 54321, withHome: true })
  const args = { domain: 'dates.example.org', smtpUrl: 'smtps://u:p@smtp.example.org:465/', emailFrom: 'hello@example.org' }
  const saved = { ...values, ...productionSettings(values, { ...args, supportEmail: 'help@example.org' }) }
  assert.equal(saved.CS_SUPPORT_EMAIL, 'help@example.org')
  assert.equal({ ...saved, ...productionSettings(saved, args) }.CS_SUPPORT_EMAIL, 'help@example.org')
})

test('the command works when the checkout is reached through a link', { skip: process.platform === 'win32' && 'links need special rights on Windows' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-link-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.symlinkSync(import.meta.dirname, path.join(dir, 'link'))
  for (const script of ['lib.mjs', 'instance-tools.mjs']) {
    const run = spawnSync(process.execPath, [path.join(dir, 'link', script)], { encoding: 'utf8' })
    assert.match(run.stderr, new RegExp(`^Usage: node ${script}`), `${script} did nothing`)
  }
})

test('a script that only loads one of the commands does not start it, whatever its first argument is', () => {
  for (const script of ['lib.mjs', 'instance-tools.mjs', 'send-mail.mjs', '../authority-service/examples.mjs']) {
    const load = `import ${JSON.stringify(new URL(script, import.meta.url).href)}; console.log('loaded')`
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', load, 'No such file'], { encoding: 'utf8' })
    assert.equal(run.stdout.trim(), 'loaded', `${script}: ${run.stderr}`)
  }
})
