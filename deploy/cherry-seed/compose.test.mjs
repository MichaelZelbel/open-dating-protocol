import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import test from 'node:test'
import { generateInstance } from './lib.mjs'

const lines = fs.readFileSync(new URL('./compose.yaml', import.meta.url), 'utf8').split('\n').filter((line) => !line.trim().startsWith('#'))
// Built here, from pinned sources: the app and migrator from their Dockerfiles (base images by digest), the
// lab PLC from a pinned did-method-plc commit and the lab PDS from the pinned stock image plus a patch, both by up.sh.
const BUILT = /^(cherry-seed-(app|migrate):\$\{CS_APP_IMAGE_TAG:-local\}|odp-plc-lab:[0-9a-f]{7}|odp-pds-lab:[0-9a-f]{12})$/

test('every image is pinned by digest, or built here from pinned sources', () => {
  const images = lines.flatMap((line) => /^\s*image:\s*(?:&\S+\s+)?([^\s*]\S*)/.exec(line)?.slice(1) ?? [])
  assert.ok(images.length >= 10)
  for (const image of images) assert.ok(/@sha256:[0-9a-f]{64}$/.test(image) || BUILT.test(image), `${image} is not pinned`)
  const contexts = lines.filter((line) => line.includes('docker-image://'))
  assert.ok(contexts.length > 0)
  for (const line of contexts) assert.match(line, /@sha256:[0-9a-f]{64}/, line)
  assert.ok(!lines.some((line) => /:latest\b/.test(line)))
})

test('the home-only secrets are interpolated with a default, so a run without a home prints no warning', () => {
  for (const name of ['CS_PLC_PG_PASSWORD', 'CS_PDS_ADMIN_PASSWORD', 'CS_PDS_PLC_KEY']) {
    const uses = lines.join('\n').match(new RegExp(`\\$\\{${name}[^}]*\\}`, 'g')) ?? []
    assert.ok(uses.length > 0, name)
    for (const use of uses) assert.equal(use, `\${${name}:-}`)
  }
})

test('up.sh recreates the functions after home-settings, before the final wait', () => {
  const up = fs.readFileSync(new URL('./up.sh', import.meta.url), 'utf8').split('\n')
  const settings = up.findIndex((line) => line.includes('home-settings "$state_dir"'))
  const recreate = up.findIndex((line, index) => index > settings && line.includes('up --no-start'))
  const final = up.findIndex((line) => line.includes('up --detach --wait --wait-timeout 600 >/dev/null'))
  assert.ok(settings > 0 && recreate > settings && final > recreate)
})

test('every published port is bound to 127.0.0.1', () => {
  const ports = []
  lines.forEach((line, index) => {
    if (line.trim() !== 'ports:') return
    for (const next of lines.slice(index + 1)) {
      if (!next.trim().startsWith('- ')) break
      ports.push(next.trim().slice(2))
    }
  })
  // The app, the API, and the home's edge port (profile `home`): a browser can reach the home only there.
  assert.equal(ports.length, 3)
  for (const port of ports) assert.match(port, /^127\.0\.0\.1:/, port)
  assert.ok(ports.includes('127.0.0.1:${CS_HOME_PORT:-9443}:${CS_HOME_PORT:-9443}/tcp'))
})

function renderServices(files, activation = {}) {
  const config = generateInstance({
    name: 'Render Fixture', slug: 'render-fixture', appId: 'render-fixture',
    appPort: 3000, apiPort: 54321, withHome: true,
  })
  const env = { PATH: process.env.PATH, ...config, CS_STATE_DIR: '/tmp/cherry-seed-render-fixture' }
  const { services } = JSON.parse(execFileSync('docker', [
    'compose', '--env-file', '/dev/null', '-f', 'compose.yaml', ...files, 'config', '--format', 'json',
  ], { cwd: import.meta.dirname, env: { ...env, ...activation }, encoding: 'utf8', timeout: 10_000, stdio: 'pipe' }))
  return services
}

test('PLC waits for PostgreSQL readiness on the TCP endpoint it uses', () => {
  const { pg, plc } = renderServices(['--profile', 'home'])
  const { host, port, username, database } = JSON.parse(plc.environment.DB_MIGRATE_CREDS_JSON)
  assert.equal(plc.depends_on.pg.condition, 'service_healthy')
  assert.deepEqual(pg.healthcheck.test, ['CMD', 'pg_isready', '-h', host, '-p', port, '-U', username, '-d', database])
})

test('Kong and functions activate together only for standalone local-home configuration', () => {
  for (const [label, activation, files, expected] of [
    ['default', {}, [], 'false'],
    ['local home', { CS_CHECK_DIAGNOSTICS: 'true' }, ['--profile', 'home'], 'true'],
    ['production', { CS_CHECK_DIAGNOSTICS: 'true' }, ['-f', 'compose.production.yaml'], 'false'],
  ]) {
    const services = renderServices(files, activation)
    for (const service of ['kong', 'functions']) {
      assert.equal(services[service].environment.CS_CHECK_DIAGNOSTICS, expected, `${label}: ${service}`)
    }
  }
})

test('only production configures the chat copy job with the same key as the worker', () => {
  const local = renderServices([])
  assert.equal(local.migrate.environment.CHERRY_SEED_CHAT_COPIES_KEY, undefined)
  const production = renderServices(['-f', 'compose.production.yaml'], { CS_LAB_MODE: 'true' })
  assert.ok(production.migrate.environment.CHERRY_SEED_CHAT_COPIES_KEY)
  assert.equal(production.migrate.environment.CHERRY_SEED_CHAT_COPIES_KEY, production.functions.environment.ODP_CHAT_COPIES_KEY)
  assert.equal(production.functions.environment.ODP_LAB_MODE, 'false')
})

test('production: every long-running service restarts after a crash and keeps a bounded log; the migrator does neither', () => {
  const services = renderServices(['--profile', 'home', '-f', 'compose.production.yaml'], { CS_LAB_MODE: 'true' })
  const oneShot = new Set(['migrate'])
  for (const [name, service] of Object.entries(services)) {
    if (oneShot.has(name)) {
      assert.notEqual(service.restart, 'unless-stopped', name)
      continue
    }
    assert.equal(service.restart, 'unless-stopped', `${name} restarts`)
    assert.equal(service.logging?.driver, 'json-file', `${name} log driver`)
    assert.equal(service.logging.options['max-size'], '10m', `${name} log size`)
    assert.equal(service.logging.options['max-file'], '3', `${name} log files`)
  }
  assert.ok(Object.keys(services).length >= 12)
})

test('production: GoTrue gets the visitor address Kong sets, a mail limit of its own, and the verify path the gateway serves', () => {
  const { auth, kong } = renderServices(['-f', 'compose.production.yaml'])
  assert.equal(auth.environment.GOTRUE_RATE_LIMIT_HEADER, 'X-Real-IP')
  assert.equal(auth.environment.GOTRUE_RATE_LIMIT_EMAIL_SENT, '100')
  assert.equal(kong.environment.KONG_REAL_IP_HEADER, 'X-Forwarded-For')
  for (const kind of ['CONFIRMATION', 'RECOVERY', 'INVITE', 'EMAIL_CHANGE']) assert.equal(auth.environment[`GOTRUE_MAILER_URLPATHS_${kind}`], '/auth/v1/verify')
})

test('the local file has no restart policy and no rate limit header (no mail, no proxy in front)', () => {
  const { auth, db } = renderServices([])
  assert.equal(db.restart, undefined)
  assert.equal(auth.environment.GOTRUE_RATE_LIMIT_HEADER, undefined)
})

test("the database and the pages get this app's own name, addresses and id", () => {
  const { migrate, app, functions } = renderServices([])
  assert.equal(migrate.environment.APP_ID, functions.environment.ODP_APP_ID)
  assert.equal(migrate.environment.APP_NAME, app.environment.APP_NAME)
  assert.equal(migrate.environment.APP_SITE_URL, functions.environment.ODP_APP_ORIGIN)
  assert.equal(app.environment.ODP_APP_ORIGIN, functions.environment.ODP_APP_ORIGIN)
  // A link a member opens never holds an address inside Docker.
  assert.equal(functions.environment.ODP_PUBLIC_API_URL, app.environment.APP_SUPABASE_URL)
  assert.equal(migrate.environment.APP_MAIL_OUTBOX, undefined, 'without a mail server nothing is kept for sending')
})

test("production: the app's own mails go out through the mail account of the sign-up mails, and reports always have an address", () => {
  const mailbox = { CS_SMTP_HOST: 'smtp.example.org', CS_SMTP_PORT: '465', CS_SMTP_USER: 'u', CS_SMTP_PASS: 'p', CS_SMTP_FROM: 'hello@example.org' }
  const before = renderServices(['-f', 'compose.production.yaml'], mailbox)
  assert.equal(before.migrate.environment.APP_MAIL_OUTBOX, 'true')
  assert.equal(before.migrate.environment.APP_SUPPORT_EMAIL, 'hello@example.org', 'an instance from before the setting existed')
  const { migrate, mail, auth, app } = renderServices(['-f', 'compose.production.yaml'], { ...mailbox, CS_SUPPORT_EMAIL: 'help@example.org' })
  assert.equal(migrate.environment.APP_SUPPORT_EMAIL, 'help@example.org')
  assert.equal(app.environment.APP_SUPPORT_EMAIL, 'help@example.org')
  assert.equal(mail.image, migrate.image)
  for (const [ours, theirs] of [['HOST', 'HOST'], ['PORT', 'PORT'], ['USER', 'USER'], ['PASS', 'PASS'], ['FROM', 'ADMIN_EMAIL']]) {
    assert.equal(mail.environment[`SMTP_${ours}`], auth.environment[`GOTRUE_SMTP_${theirs}`], ours)
  }
  assert.deepEqual(Object.keys(mail.networks).sort(), ['internal', 'warm'])
  assert.equal(mail.ports, undefined)
})
