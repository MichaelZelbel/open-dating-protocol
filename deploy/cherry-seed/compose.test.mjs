import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { generateInstance, readInstance } from './lib.mjs'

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

test('generated instance names respect the closing quote in Compose dotenv files', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-dotenv-'))
  try {
    const env = { PATH: process.env.PATH, XDG_STATE_HOME: scratch }
    const init = (name) => spawnSync(process.execPath,
      ['lib.mjs', 'init', '--name', name, '--port', '3000', '--api-port', '54321'],
      { cwd: import.meta.dirname, env, encoding: 'utf8', timeout: 10_000 })
    const bad = init('Invalid\\')
    assert.equal(bad.status, 1, bad.stderr)
    assert.match(bad.stderr, /Setting CS_NAME cannot be written/)
    assert.equal(fs.existsSync(path.join(scratch, 'cherry-seed', 'invalid')), false)
    const name = 'Valid\\Name\\\\'
    const good = init(name)
    assert.equal(good.status, 0, good.stderr)
    const dir = good.stdout.trim()
    const file = path.join(dir, 'instance.env')
    const render = () => spawnSync('docker',
      ['compose', '--env-file', file, '-f', 'compose.yaml', 'config', '--environment'],
      { cwd: import.meta.dirname, env: { ...env, CS_STATE_DIR: dir }, encoding: 'utf8', timeout: 10_000 })
    assert.equal(readInstance(dir).CS_NAME, name)
    const rendered = render()
    assert.equal(rendered.status, 0, rendered.stderr)
    assert.ok(rendered.stdout.split('\n').includes('CS_NAME=' + name))
    fs.appendFileSync(file, "CS_NAME='Invalid\\'\n")
    assert.throws(() => readInstance(dir), /expected format/)
    assert.equal(render().status, 1)
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
})

test('Kong and functions activate together only for standalone local-home configuration', () => {
  const config = generateInstance({
    name: 'Render Fixture', slug: 'render-fixture', appId: 'render-fixture',
    appPort: 3000, apiPort: 54321, withHome: true,
  })
  const env = { PATH: process.env.PATH, ...config, CS_STATE_DIR: '/tmp/cherry-seed-render-fixture' }
  for (const [label, activation, files, expected] of [
    ['default', {}, [], 'false'],
    ['local home', { CS_CHECK_DIAGNOSTICS: 'true' }, ['--profile', 'home'], 'true'],
    ['production', { CS_CHECK_DIAGNOSTICS: 'true' }, ['-f', 'compose.production.yaml'], 'false'],
  ]) {
    const { services } = JSON.parse(execFileSync('docker', [
      'compose', '--env-file', '/dev/null', '-f', 'compose.yaml', ...files, 'config', '--format', 'json',
    ], { cwd: import.meta.dirname, env: { ...env, ...activation }, encoding: 'utf8', timeout: 10_000, stdio: 'pipe' }))
    for (const service of ['kong', 'functions']) {
      assert.equal(services[service].environment.CS_CHECK_DIAGNOSTICS, expected, `${label}: ${service}`)
    }
  }
})
