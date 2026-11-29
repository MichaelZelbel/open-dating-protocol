import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { formatFailure, openOwnerSession, projectEvents, readSession } from './managed-check.mjs'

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

for (const mode of ['noisy', 'delayed', 'replay', 'interrupted', 'overflow', 'stall', 'failed-lookup', 'ambiguous-lookup']) {
  test(`collector preserves matching events with ${mode} Docker reads`, { timeout: 8_000 }, async (t) => {
    const scratch = mkdtempSync(join(tmpdir(), 'cherry-seed-check-'))
    const fixture = join(scratch, 'request.json')
    const script = fileURLToPath(new URL('./managed-check-docker.fixture.mjs', import.meta.url))
    writeFileSync(join(scratch, 'docker'), `#!/bin/sh\nexec node "$CS_DOCKER_SCRIPT" "$@"\n`, { mode: 0o755 })
    const env = { PATH: `${scratch}:${process.env.PATH}`, CS_DOCKER_FIXTURE: fixture, CS_DOCKER_SCRIPT: script }
    for (const [key, value] of Object.entries(env)) {
      const before = process.env[key]
      process.env[key] = value
      t.after(() => {
        if (before === undefined) delete process.env[key]
        else process.env[key] = before
      })
    }
    t.after(() => rmSync(scratch, { recursive: true, force: true }))

    const { failure } = await openOwnerSession((id) => {
      writeFileSync(fixture, JSON.stringify({ id, time, mode }))
      return Response.json({ error: knownError }, { status: 503 })
    }, 'cherry-seed-collector-fixture')
    const complete = ['noisy', 'delayed', 'replay'].includes(mode)
    const missing = ['failed-lookup', 'ambiguous-lookup'].includes(mode)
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
