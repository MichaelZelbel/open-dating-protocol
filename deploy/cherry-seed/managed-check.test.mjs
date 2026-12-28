import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { renderEnv, stateDir } from './lib.mjs'
import { checkerTimeout, runCheck, verifyFailure, verifyKongFailure } from './managed-check-fixture.mjs'
import { formatFailure, homeProfileCheck, openOwnerSession, projectEvents, readSession } from './managed-check.mjs'

const id = 'a'.repeat(32)
const otherId = 'b'.repeat(32)
const time = '2026-11-28T12:00:00.123456789Z'
const knownError = 'Your profile could not be prepared. Try again.'
const noEvidence = { kong: [], functions: [] }
const failure = { id, time, status: 503, signature: 'managed-profile-unavailable' }
const kongLine = (marker, stage, status) =>
  `${time} 2026/11/28 12:00:00 [notice] 10#0: *12 [kong] [string "if not true or kong.request.get_method() ~= "..."]:7 [post-function] cs-check-kong ${marker} ${stage} ${status} while logging request, client: 127.0.0.1, request: "POST /functions/v1/odp-managed HTTP/1.1"`

test('response signatures preserve status and exclude response content', async () => {
  for (const [body, type, expected] of [
    ['<h1>profile-sentinel</h1>', 'text/html', 'non-json'],
    ['{"error":"profile-sentinel"', 'application/json', 'malformed-json'],
    [JSON.stringify({ error: knownError, profile: 'profile-sentinel' }), 'application/json', 'managed-profile-unavailable'],
    ['{"error":"profile-sentinel"}', 'application/json', 'other-json'],
    ['', 'text/plain', 'empty-body'],
  ]) {
    const response = new Response(body, { status: 503, headers: { 'content-type': type } })
    const { signature } = await readSession(response)
    assert.equal(signature, expected)
    const output = formatFailure({ ...failure, status: response.status, signature }, noEvidence)
    assert.match(output, /owner-session .*HTTP 503/)
    assert.doesNotMatch(output, /profile-sentinel|Your profile could/)
  }
  const unreadable = new Response('profile-sentinel', { status: 503 })
  await unreadable.text()
  assert.deepEqual(await readSession(unreadable), { signature: 'unreadable-body' })
})

test('successful responses require an intact owner session', async () => {
  const session = { ok: true, did: 'did:example:owner', accessJwt: 'auth-sentinel', spaceUri: 'at://did:example:owner/profile' }
  assert.deepEqual(await readSession(Response.json(session)), { session })
  assert.deepEqual(await readSession(Response.json({ ...session, spaceUri: undefined })), { signature: 'invalid-session' })
  assert.deepEqual(await readSession(new Response('{ auth-sentinel')), { signature: 'invalid-session' })
})

test('exact marker and event fields separate overlapping requests with the same HTTP status', () => {
  const kong = (stage, status = 503) => projectEvents('kong', [
    kongLine(otherId, 'error', status),
    kongLine(id, stage, status) + ' authorization: auth-sentinel',
    kongLine(id, stage, status).replace(time, '2026-02-30T12:00:00.123456789Z'),
  ].join('\n'), id)
  const functions = projectEvents('functions', [
    `${time} cs-check-functions ${otherId} worker 503`,
    `${time} cs-check-functions ${id} entered`,
    `${time} cs-check-functions ${id} worker 503`,
    `${time} cs-check-functions ${id} worker 503 profile-sentinel`,
    `${time} worker printed cs-check-functions ${id} dispatch-error`,
  ].join('\n'), id)
  assert.deepEqual(functions.map(({ stage }) => stage), ['entered', 'worker'])
  assert.equal(kong('service').length, 1)

  const worker = formatFailure(failure, { kong: kong('service'), functions })
  assert.match(worker, /origin=managed worker/)
  assert.ok(!worker.includes(otherId))
  assert.doesNotMatch(worker, /auth-sentinel|profile-sentinel/)
  assert.match(formatFailure(failure, { kong: kong('exit'), functions: [] }), /origin=Kong/)
  assert.match(formatFailure(failure, { kong: kong('error'), functions: [] }), /origin=Kong/)
  const dispatch = projectEvents('functions', `${time} cs-check-functions ${id} dispatch-error`, id)
  assert.match(formatFailure({ ...failure, status: 500 }, { kong: kong('service', 500), functions: dispatch }), /origin=functions dispatch/)
  assert.match(formatFailure(failure, { kong: kong('service'), functions: dispatch }), /origin=upstream of Kong \(finer attribution unavailable\)/)
  assert.match(formatFailure(failure, { kong: kong('service', 500), functions }), /origin=unknown \(Kong status disagrees\)/)
  assert.match(formatFailure(failure, noEvidence), /origin=unknown; Kong=\[evidence-unavailable\]; functions=\[evidence-unavailable\]/)
  assert.match(formatFailure(failure, { kong: kong('exit'), functions: [], incomplete: { kong: true } }),
    /origin=unknown \(Kong evidence incomplete\)/)
  assert.match(formatFailure(failure, { ...noEvidence, incomplete: { kong: true } }),
    /Kong=\[evidence-unavailable, collection-incomplete\]/)
})

const failLine = (failure) => `FAIL ${homeProfileCheck} (${failure})`
const kongFailure = (evidence) => failLine(formatFailure({ ...failure, signature: 'other-json' }, evidence))
const kongExit = projectEvents('kong', kongLine(id, 'exit', 503), id)
const childResult = (line, stderr = '') => ({
  status: 1, stdout: `${line}\nPASS the test accounts are removed\n`, stderr,
})
const evidenceError = (origin) => ({
  code: 'ERR_ASSERTION', message: `${origin}: expected the marked check request to produce matching service evidence`,
})

function report(t, result) {
  const emitted = t.mock.method(console, 'error', () => {})
  assert.throws(() => verifyKongFailure(result), evidenceError('Kong'))
  assert.equal(emitted.mock.callCount(), 1)
  return emitted.mock.calls[0].arguments[0]
}

for (const [field, alter] of [
  ['formatted FAIL line', () => ''],
  ['owner-session time', (line) => line.replace(time, 'unknown')],
  ['HTTP status', (line) => line.replace('HTTP 503', 'HTTP unavailable').replace('origin=Kong', 'origin=unknown')],
  ['signature', (line) => line.replace('other-json', 'non-json')],
  ['request ID', (line) => line.replace(id, 'invalid')],
  ['origin', (line) => line.replace('origin=Kong', 'origin=unknown')],
  ['Kong evidence', (line) => line.replace('exit 503', 'error 503')],
  ['functions evidence', (line) => line.replace('functions=[evidence-unavailable]', `functions=[${time} entered]`)],
  ['line ending', (line) => line + '; extra field'],
]) {
  test(`Kong mismatch report identifies the first mismatch in ${field}`, (t) => {
    const line = alter(kongFailure({ ...noEvidence, kong: kongExit }))
    const diagnostic = report(t, childResult(line))
    assert.equal(diagnostic.split('\n')[0], field === 'formatted FAIL line' ? 'Formatted FAIL line absent' : line)
    assert.ok(diagnostic.includes(`\nFirst mismatch: ${field}\n`))
    if (field === 'formatted FAIL line' || field === 'request ID') {
      assert.match(diagnostic, /^Kong events unavailable without a valid request ID$/m)
    }
  })
}

test('Kong mismatch report preserves all projected Kong stages and excludes sentinels', async (t) => {
  const response = Response.json({ profile: 'fixture-profile-sentinel', accessJwt: 'Bearer eyJsecret.token' }, { status: 503 })
  const { signature } = await readSession(response)
  const kong = projectEvents('kong', [
    kongLine(otherId, 'exit', 503),
    kongLine(id, 'exit', 503) + ' Bearer eyJsecret.token fixture-profile-sentinel accessJwt',
    kongLine(id, 'error', 503),
    kongLine(id, 'service', 503),
  ].join('\n'), id)
  const output = report(t, childResult(failLine(formatFailure({ ...failure, signature }, {
    ...noEvidence, kong, incomplete: { kong: true },
  })), `Owner-session collector ${otherId}: Kong complete; functions incomplete\n`
    + `Owner-session collector ${id}: Kong incomplete; functions complete\n`))
  assert.ok(output.includes(`Kong events for ${id}: ${time} exit 503, ${time} error 503, ${time} service 503\n`))
  assert.ok(output.includes('In-window collector status: Kong incomplete; functions complete'))
  assert.doesNotMatch(output, /fixture-profile-sentinel|Bearer |eyJsecret|accessJwt/)
  assert.ok(!output.includes(otherId))
})

test('Kong mismatch report marks absent events and unavailable collector metadata', (t) => {
  const output = report(t, childResult(kongFailure(noEvidence), `Owner-session collector ${otherId}: Kong complete; functions complete\n`))
  assert.ok(output.includes(`Kong events for ${id}: absent`))
  assert.ok(output.includes('In-window collector status: Kong unavailable; functions unavailable'))
})

test('verifier reports only after the existing checks pass and only for a Kong mismatch', (t) => {
  const emitted = t.mock.method(console, 'error', () => {})
  t.mock.method(console, 'log', () => {})
  assert.equal(verifyKongFailure(childResult(kongFailure({ ...noEvidence, kong: kongExit }))), id)
  for (const origin of ['managed worker', 'functions dispatch']) {
    assert.throws(() => verifyFailure(childResult(''), 503, 'other-json', origin, 'service 503', 'TIME entered'),
      evidenceError(origin))
  }
  for (const [result, message] of [
    [{ ...childResult(''), status: 0 }, 'check must exit 1'],
    [{ ...childResult(''), stdout: '' }, 'account cleanup must pass'],
    [childResult('', 'fixture-profile-sentinel'), 'failure output must exclude response and credential sentinels'],
  ]) {
    assert.throws(() => verifyKongFailure(result), { code: 'ERR_ASSERTION', message: new RegExp(`^Kong: ${message}`) })
  }
  assert.equal(emitted.mock.callCount(), 0)
})

test('transport failure prints fixed evidence when the project has no containers', async () => {
  let marker
  const result = await openOwnerSession((id) => {
    marker = id
    throw new Error('auth-sentinel')
  }, 'cherry-seed-nonexistent-managed-check-test')
  assert.match(marker, /^[a-f0-9]{32}$/)
  assert.match(result.failure, /HTTP unavailable; signature=transport-failure/)
  assert.doesNotMatch(result.failure, /auth-sentinel/)
})

const runtime = new URL('./managed-check.runtime.mjs', import.meta.url)
const fixtureModule = new URL('./managed-check-fixture.mjs', import.meta.url)
const checkout = fileURLToPath(new URL('../..', import.meta.url))

test('fixture dispatches direct and symlink launches and its helpers stay inert on import', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'cherry-seed-entry-'))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const alias = join(scratch, 'alias.mjs')
  symlinkSync(fileURLToPath(runtime), alias)
  writeFileSync(join(scratch, 'git'), '#!/bin/sh\nexit 73\n', { mode: 0o755 })
  const launch = (...args) => spawnSync(process.execPath, args, {
    env: { ...process.env, PATH: `${scratch}:${process.env.PATH}` }, encoding: 'utf8', timeout: 5_000,
  })
  for (const entry of [fileURLToPath(runtime), alias]) {
    const result = launch(entry)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stdout, /^Fixture instance:/)
    assert.match(result.stderr, /Command failed: git worktree add/)
  }
  const loader = join(scratch, 'loader.mjs')
  writeFileSync(loader, `
    import { unlinkSync } from 'node:fs'
    export async function resolve(specifier, context, nextResolve) {
      const resolved = await nextResolve(specifier, context)
      if (!context.parentURL) unlinkSync(${JSON.stringify(alias)})
      return resolved
    }
  `)
  const registerLoader = `import { register } from 'node:module'; register(${JSON.stringify(pathToFileURL(loader).href)})`
  const removedAlias = launch('--import', `data:text/javascript,${encodeURIComponent(registerLoader)}`, alias)
  assert.equal(removedAlias.status, 1, removedAlias.stderr)
  assert.match(removedAlias.stdout, /^Fixture instance:/)
  assert.match(removedAlias.stderr, /Command failed: git worktree add/)
  symlinkSync(fileURLToPath(fixtureModule), alias)

  const importer = join(scratch, 'importer.mjs')
  const importFixture = `await import(${JSON.stringify(fixtureModule.href)})`
  writeFileSync(importer, importFixture)
  const unrelated = join(scratch, 'unrelated.mjs')
  writeFileSync(unrelated, '')
  for (const imported of [
    launch(importer),
    launch('--input-type=module', '-e', importFixture),
    ...[fileURLToPath(fixtureModule), alias, alias + '.missing', unrelated].map((arg) =>
      launch('--input-type=module', '-e', importFixture, arg)),
  ]) {
    assert.equal(imported.status, 0, imported.stderr)
    assert.equal(imported.stdout + imported.stderr, '')
  }
})

function dockerFixture(t) {
  const scratch = mkdtempSync(join(tmpdir(), 'cherry-seed-check-'))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const fixture = join(scratch, 'request.json')
  const script = fileURLToPath(new URL('./managed-check-docker.fixture.mjs', import.meta.url))
  writeFileSync(join(scratch, 'docker'), `#!/bin/sh\nexec node "$CS_DOCKER_SCRIPT" "$@"\n`, { mode: 0o755 })
  const env = { PATH: `${scratch}:${process.env.PATH}`, CS_DOCKER_FIXTURE: fixture, CS_DOCKER_SCRIPT: script }
  return { scratch, fixture, env }
}

const incompleteModes = ['interrupted', 'overflow', 'stall', 'failed-lookup', 'ambiguous-lookup']
const collectionCases = [
  ...['noisy', 'delayed', 'replay', ...incompleteModes, 'missing-kong', 'missing-functions'].map((mode) => [mode, 'functions']),
  ...incompleteModes.map((mode) => [mode, 'kong']),
]
for (const [mode, target] of collectionCases) {
  test(`collector preserves matching events with ${mode} Docker reads for ${target}`, { timeout: 8_000 }, async (t) => {
    const { fixture, env } = dockerFixture(t)
    for (const [key, value] of Object.entries(env)) {
      const before = process.env[key]
      process.env[key] = value
      t.after(() => {
        if (before === undefined) delete process.env[key]
        else process.env[key] = before
      })
    }

    const emptyRead = mode === 'missing-kong' || mode === 'missing-functions'
    if (emptyRead) {
      const now = performance.now.bind(performance)
      // Close the window after one empty snapshot so a deadline-killed reread cannot replace it.
      t.mock.method(performance, 'now', () => now() + (existsSync(fixture + '.empty-read') ? 2_000 : 0))
    }
    const { failure, collectorStatus } = await openOwnerSession((id) => {
      writeFileSync(fixture, JSON.stringify({ id, time, mode, target }))
      return Response.json({ error: knownError }, { status: 503 })
    }, 'cherry-seed-collector-fixture')
    const output = report(t, childResult(failLine(failure), collectorStatus))
    if (emptyRead) {
      const states = mode === 'missing-kong' ? 'Kong container missing; functions complete' : 'Kong complete; functions container missing'
      assert.ok(output.includes(`In-window collector status: ${states}`), output)
      assert.match(failure, /Kong=\[evidence-unavailable\]; functions=\[evidence-unavailable\]$/)
      return
    }
    if (target === 'kong') {
      assert.ok(output.includes('In-window collector status: Kong incomplete; functions container missing'), output)
      assert.match(failure, /origin=unknown \(Kong evidence incomplete\)/)
      return
    }
    const complete = ['noisy', 'delayed', 'replay'].includes(mode)
    const missing = ['failed-lookup', 'ambiguous-lookup'].includes(mode)
    assert.ok(output.includes(`In-window collector status: Kong complete; functions ${complete ? 'complete' : 'incomplete'}`), output)
    const origin = complete ? 'managed worker' : 'upstream of Kong (functions evidence incomplete)'
    assert.ok(failure.includes(`origin=${origin};`), failure)
    assert.ok(failure.includes(`Kong=[${time} service 503]`))
    const functions = missing ? 'evidence-unavailable' : `${time} entered, ${time} worker 503`
    assert.ok(failure.includes(`functions=[${functions}`))
    assert.equal(failure.includes('collection-incomplete'), !complete)
    assert.doesNotMatch(failure, /dispatch-error/)
    if (mode === 'delayed') {
      assert.match(readFileSync(fixture + '.kong', 'utf8'), /^withheld\nemitted\n/)
    }
    if (mode === 'replay') {
      assert.match(readFileSync(fixture + '.functions', 'utf8'), /^interrupted\ncomplete\n/)
    }
    assert.doesNotMatch(failure, /profile-sentinel/)
  })
}


test('an unrecognized collector state leaves the other service visible', (t) => {
  const emitted = t.mock.method(console, 'error', () => {})
  for (const [metadata, expected] of [
    ['Kong unknown-state; functions complete', 'Kong unavailable; functions complete'],
    ['Kong incomplete; functions unknown-state', 'Kong incomplete; functions unavailable'],
  ]) {
    const result = childResult(kongFailure(noEvidence), `Owner-session collector ${id}: ${metadata}\n`)
    assert.throws(() => verifyKongFailure(result), evidenceError('Kong'))
    assert.ok(emitted.mock.calls.at(-1).arguments[0].endsWith(`In-window collector status: ${expected}`))
  }
})

test('the checker comes from the selected checkout, independent of the caller and helper', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'cherry-seed-checkout-'))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const caller = join(scratch, 'caller')
  const selected = join(scratch, 'selected')
  const scripts = join(selected, 'deploy/cherry-seed')
  mkdirSync(caller)
  mkdirSync(scripts, { recursive: true })
  writeFileSync(join(scripts, 'check.mjs'), "console.log('selected checkout checker')")

  const previous = process.cwd()
  process.chdir(caller)
  try {
    const result = await runCheck(selected, 'checkout-probe', process.env)
    assert.deepEqual(result, { status: 0, stdout: 'selected checkout checker\n', stderr: '' })
  } finally {
    process.chdir(previous)
  }
})

test('the launcher waits for the checker to exit after cancelling it', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'cherry-seed-deadline-'))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const scripts = join(scratch, 'deploy/cherry-seed')
  mkdirSync(scripts, { recursive: true })
  writeFileSync(join(scripts, 'check.mjs'), `
    console.log(process.pid)
    process.on('SIGTERM', () => {})
    setInterval(() => {}, 1000)
  `)
  const result = await runCheck(scratch, 'deadline-probe', process.env, 2_000)
  assert.equal(result.status, null)
  assert.match(result.stdout, /^\d+\n$/)
  assert.throws(() => process.kill(Number(result.stdout), 0), { code: 'ESRCH' })
})

test('the fixture child supplies marker-linked collector status and the standalone checker stays quiet', { timeout: 2 * checkerTimeout + 5_000 }, async (t) => {
  const { scratch, fixture, env } = dockerFixture(t)
  const childEnv = { ...process.env, ...env, XDG_STATE_HOME: scratch }
  delete childEnv.CS_MANAGED_FIXTURE_DIAGNOSTICS
  const name = 'collector-child'
  const instance = stateDir(name, childEnv)
  mkdirSync(instance, { recursive: true })
  let email
  let requestId
  let slowHealthProbe = true
  let ownerRequests = 0
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const path = req.url.split('?')[0]
    let data = {}
    if (path === '/' && slowHealthProbe) {
      slowHealthProbe = false
      // This is within the checker’s 10-second health budget but exceeds the former wrapper budget.
      await delay(5_250)
    }
    if (path === '/auth/v1/signup') {
      email = JSON.parse(body).email
      data = { id: email }
    } else if (path === '/auth/v1/token') {
      data = { access_token: 'test-token' }
    } else if (path === '/rest/v1/rpc/my_account') {
      data = { email }
    } else if (path === '/rest/v1/listings') {
      data = []
    } else if (path === '/functions/v1/odp-managed' && req.method === 'POST') {
      // The checker asks for both test accounts in each run; the evidence belongs to the first request of a run.
      if (ownerRequests++ % 2 === 0) {
        requestId = req.headers['x-cherry-seed-check-id']
        writeFileSync(fixture, JSON.stringify({ id: requestId, time, mode: 'child' }))
      }
      res.statusCode = 503
      data = { error: knownError, profile: 'fixture-profile-sentinel', accessJwt: 'Bearer eyJsecret.token' }
    } else if (path === '/rest/v1/profiles' && !req.headers.apikey) {
      res.statusCode = 401
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(data))
  })
  server.listen(0, '127.0.0.1')
  t.after(() => new Promise((resolve) => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  await once(server, 'listening', { signal: AbortSignal.timeout(5_000) })
  const port = String(server.address().port)
  writeFileSync(join(instance, 'instance.env'), renderEnv({
    CS_APP_PORT: port, CS_API_PORT: port, CS_HOME_PORT: port, CS_WITH_HOME: 'true',
    ANON_KEY: 'test-anon', SERVICE_ROLE_KEY: 'test-service',
  }))

  const result = await runCheck(checkout, name, childEnv)
  assert.match(result.stdout, /^PASS the app answers$/m)
  const output = report(t, result)
  assert.match(requestId, /^[a-f0-9]{32}$/)
  assert.ok(output.includes('First mismatch: signature'))
  assert.ok(output.includes(`Kong events for ${requestId}: ${time} exit 503`))
  assert.ok(output.includes('In-window collector status: Kong complete; functions container missing'), output)
  assert.doesNotMatch(output, /fixture-profile-sentinel|Bearer |eyJsecret|accessJwt/)

  const standalone = await new Promise((resolve) => {
    execFile(process.execPath, ['deploy/cherry-seed/check.mjs', '--name', name], {
      cwd: checkout, env: childEnv, timeout: checkerTimeout, killSignal: 'SIGKILL',
    }, (error, stdout, stderr) => resolve({ status: error?.code, stdout, stderr }))
  })
  assert.equal(standalone.status, 1)
  assert.match(standalone.stdout, new RegExp(`request-id=${requestId}; origin=Kong`))
  // The second test account is probed even though the first failed, and its failure is a line of its own.
  assert.match(standalone.stdout, new RegExp(`^FAIL ${homeProfileCheck} for Checkb \\(`, 'm'))
  assert.equal(standalone.stderr, '')
})
