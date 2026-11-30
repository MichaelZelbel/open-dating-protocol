import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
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

function renderCompose(files, env) {
  const { services } = JSON.parse(execFileSync('docker', [
    'compose', '--env-file', '/dev/null', ...files, 'config', '--format', 'json',
  ], { cwd: import.meta.dirname, env: { PATH: process.env.PATH, ...env }, encoding: 'utf8', timeout: 10_000, stdio: 'pipe' }))
  return services
}

function renderServices(files, activation = {}) {
  const config = generateInstance({
    name: 'Render Fixture', slug: 'render-fixture', appId: 'render-fixture',
    appPort: 3000, apiPort: 54321, withHome: true,
  })
  return renderCompose(['-f', 'compose.yaml', ...files], {
    ...config, CS_STATE_DIR: '/tmp/cherry-seed-render-fixture', ...activation,
  })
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
function assertProxyHeadersMount(home) {
  const [, entrypoint] = home.entrypoint
  const source = target => home.volumes.find(volume => volume.target === target)
  const entry = source(entrypoint)
  assert.ok(entry?.type === 'bind' && entry.read_only, entrypoint)
  assert.equal(entry.source, fileURLToPath(new URL('./home.mjs', import.meta.url)))

  const specifiers = JSON.parse(execFileSync(process.execPath, [
    '--experimental-vm-modules', '--input-type=module', '-e', `
      import { readFileSync } from 'node:fs'
      import { SourceTextModule } from 'node:vm'
      const entry = new SourceTextModule(readFileSync(process.argv[1], 'utf8'))
      console.log(JSON.stringify(entry.dependencySpecifiers))
    `, entry.source,
  ], { encoding: 'utf8', timeout: 10_000, stdio: 'pipe' }))

  const relativeImports = specifiers.filter(name => name.startsWith('./') || name.startsWith('../'))
  const sources = relativeImports.map(specifier => {
    const target = path.posix.resolve(path.posix.dirname(entrypoint), specifier)
    const mount = source(target)
    assert.ok(mount?.type === 'bind' && mount.read_only, target)
    assert.ok(fs.statSync(mount.source).isFile(), mount.source)
    return mount.source
  })
  assert.ok(sources.includes(fileURLToPath(new URL('../../demo/proxy-headers.mjs', import.meta.url))),
    'home must import the tracked shared proxy module')
}

test('standalone home mounts the proxy header import at its resolved path', () => {
  assertProxyHeadersMount(renderServices(['--profile', 'home']).home)
})

test('kept demo home mounts the proxy header import at its resolved path', () => {
  const { home } = renderCompose(['-f', '../../demo/kept-home.yaml'], {
    KEPT_HOME_SLUG: 'render-fixture', KEPT_HOME_PORT: '9443',
    KEPT_HOME_APP_ID: 'render-fixture', KEPT_HOME_APP_NAME: 'Render Fixture',
    KEPT_HOME_CONFIG_DIR: '/tmp/kept-render-fixture/config',
    KEPT_INSTANCE_NETWORK_1: 'fixture-one', KEPT_INSTANCE_NETWORK_2: 'fixture-two',
    KEPT_INSTANCE_NETWORK_3: 'fixture-three', ODP_DEMO_PG_PASSWORD: 'fixture',
    ODP_DEMO_TLS_DIR: '/tmp/kept-render-fixture/tls', ODP_DEMO_JWT_A: 'fixture',
    ODP_DEMO_ADMIN_A: 'fixture', ODP_DEMO_ADMIN_B: 'fixture', ODP_DEMO_PLC_A: 'fixture',
  })
  assertProxyHeadersMount(home)
})
