import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { cutover } from '../../demo/migration-cutover.mjs'
import { assertAdmissionDenied, registerRiver } from '../../demo/migration-startup.mjs'
import { buildConfig, destinationPolicy, hostDid, parseSpaceUri, plan, rotationKeyList, sameRecords, spaceKey, spaceUri } from './lib.mjs'

const did = 'did:plc:abcdefghijklmnopqrstuvwx'
const base = { did, source: 'https://pds.old.test', dest: 'https://pds.new.test', exportDir: '/tmp/odp-export-test' }

test('a record compares equal whatever its key order', () => {
  assert.ok(sameRecords({ a: 1, b: { c: [1, 2], d: 'x' } }, { b: { d: 'x', c: [1, 2] }, a: 1 }))
  assert.ok(!sameRecords({ a: 1 }, { a: 2 }))
})

test('the policy of a Space that names apps is never copied by accident', () => {
  const source = { visibility: 'private', allowedApps: ['https://accounts.old.test/v1/apps/x/client-metadata.json'] }
  assert.throws(() => destinationPolicy(source, undefined), /--allowed-app/)
  assert.deepEqual(destinationPolicy(source, ['https://accounts.new.test/v1/apps/x/client-metadata.json']).allowedApps,
    ['https://accounts.new.test/v1/apps/x/client-metadata.json'])
  const closed = destinationPolicy({ ...source, publicRead: true }, [])
  assert.deepEqual(closed.allowedApps, [])
  assert.equal(closed.publicRead, false, 'an empty app list never keeps public reads on')
  assert.deepEqual(destinationPolicy({ visibility: 'private' }, undefined), { visibility: 'private' })
})

test('Space addresses must belong to the account', () => {
  assert.equal(parseSpaceUri(spaceUri(did, 'profile'), did).skey, 'profile')
  assert.throws(() => parseSpaceUri(spaceUri('did:plc:zzzzzzzzzzzzzzzzzzzzzzzz', 'profile'), did), /Not a Space/)
  assert.throws(() => parseSpaceUri('at://nope', did), /Not a Space/)
})

test('Space folders are keyed by the Space address, not by position', () => {
  assert.equal(spaceKey(spaceUri(did, 'a')), spaceKey(spaceUri(did, 'a')))
  assert.notEqual(spaceKey(spaceUri(did, 'a')), spaceKey(spaceUri(did, 'b')))
})

test('the destination home is named by did:web', () => {
  assert.equal(hostDid('https://pds.cherishly.date'), 'did:web:pds.cherishly.date')
  assert.equal(hostDid('http://pds-b.odp.test:3000'), 'did:web:pds-b.odp.test%3A3000')
})

test('the configuration refuses insecure addresses and reads secrets only from the environment', () => {
  assert.throws(() => buildConfig({ ...base, source: 'http://pds.old.test' }, {}), /https/)
  assert.equal(buildConfig({ ...base, source: 'http://pds.old.test', allowInsecure: true }, {}).source, 'http://pds.old.test')
  assert.throws(() => buildConfig({ ...base, did: 'did:web:x' }, {}), /did:plc/)
  const config = buildConfig(base, { ODP_MIGRATE_SOURCE_PASSWORD: 'secret-value' })
  assert.equal(config.sourcePassword, 'secret-value')
  assert.equal(config.plcUrl, 'https://plc.directory')
  assert.equal(config.spaces[0].uri, `at://${did}/space/com.opendatingprotocol.datingSpace/profile`)
  assert.ok(!plan(config).includes('secret-value'))
})

test('--allowed-app none means a policy with no apps', () => {
  assert.deepEqual(buildConfig({ ...base, allowedApp: ['none'] }, {}).allowedApps, [])
  assert.equal(buildConfig(base, {}).allowedApps, undefined)
})

test('the rotation list keeps the person own key first and refuses more than five keys', () => {
  assert.deepEqual(rotationKeyList('did:key:me', ['did:key:new'], ['did:key:standby']), ['did:key:me', 'did:key:new', 'did:key:standby'])
  assert.deepEqual(rotationKeyList('did:key:me', ['did:key:me', 'did:key:new']), ['did:key:me', 'did:key:new'])
  assert.throws(() => rotationKeyList('did:key:me', ['a', 'b', 'c'], ['d', 'e']), /at most 5/)
})

const plc = 'http://private-plc.test:3000'
const homes = {
  a: { id: 'a', pds: 'https://pds-a.test', hostname: 'pds-a.test' },
  b: { id: 'b', pds: 'https://pds-b.test', hostname: 'pds-b.test' },
}
const signup = { password: 'fixture-password', recoveryKey: 'did:key:fixture' }

test('River’s signup uses an invite only after the private PLC is ready', async t => {
  const requests = []
  const plcRedirectModes = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const pathname = new URL(url).pathname
    requests.push(pathname)
    if (url === `${plc}/_health`) {
      plcRedirectModes.push(options.redirect)
      return new Response(null, { status: plcRedirectModes.length === 1 ? 503 : 200 })
    }
    switch (pathname) {
      case '/xrpc/_health':
        return new Response(null)
      case '/xrpc/com.atproto.server.describeServer':
        return Response.json({ spacesAlpha: true })
      case '/xrpc/com.atproto.server.createInviteCode':
        return Response.json({ code: 'fixture-invite' })
      case '/xrpc/com.atproto.server.createAccount':
        assert.equal(url, `${homes.a.pds}${pathname}`)
        assert.equal(JSON.parse(options.body).inviteCode, 'fixture-invite')
        assert.equal(JSON.parse(options.body).recoveryKey, signup.recoveryKey)
        return Response.json({ did })
      default:
        assert.fail(`Unexpected request: ${url}`)
    }
  })

  assert.deepEqual(await registerRiver(homes, plc, signup), { did })
  assert.deepEqual(plcRedirectModes, ['error', 'error'])
  assert.deepEqual(requests, [
    '/_health', '/_health',
    '/xrpc/_health', '/xrpc/_health',
    '/xrpc/com.atproto.server.describeServer', '/xrpc/com.atproto.server.describeServer',
    '/xrpc/com.atproto.server.createInviteCode', '/xrpc/com.atproto.server.createAccount',
  ])
})

test('River’s signup never reaches either PDS after a PLC readiness timeout', async t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url)
    return url === `${plc}/_health` ? new Response(null, { status: 503 }) : Response.json({ spacesAlpha: true })
  })

  await assert.rejects(registerRiver(homes, plc, signup, 100), /Timed out waiting for private PLC to become ready: \/_health: HTTP 503/)
  assert.ok(requests.length > 0)
  assert.ok(requests.every(url => url === `${plc}/_health`))
})

const healthChecks = [
  [`${plc}/_health`, 'private PLC to become ready'],
  [`${homes.a.pds}/xrpc/_health`, 'a to start'],
  [`${homes.b.pds}/xrpc/_health`, 'b to start'],
]
for (const [index, [url, description]] of healthChecks.entries()) {
  test(`River’s signup stays blocked after late health for ${description}`, async t => {
    let now = 0
    const requests = []
    t.mock.method(Date, 'now', () => now)
    t.mock.method(globalThis, 'fetch', async request => {
      requests.push(request)
      if (request === url) now += 60_001
      return request.endsWith('/_health') ? new Response(null) : Response.json({ spacesAlpha: true })
    })

    await assert.rejects(registerRiver(homes, plc, signup), new RegExp(`Timed out waiting for ${description}`))
    assert.deepEqual(requests, healthChecks.slice(0, index + 1).map(([endpoint]) => endpoint))
  })
}

test('Space admission denial requires the exact XRPC status and code', async t => {
  let status = 400
  let error = 'InvalidRequest'
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, `${homes.b.pds}/xrpc/com.atproto.space.authorizeSpaceSync`)
    return Response.json({ error, message: 'HTTP 400 SpaceNotFound' }, { status })
  })

  await assert.rejects(assertAdmissionDenied(homes.b, {}), /InvalidRequest/)
  error = 'SpaceNotFound'
  await assertAdmissionDenied(homes.b, {})
  status = 503
  await assert.rejects(assertAdmissionDenied(homes.b, {}), { code: 'ERR_ASSERTION' })
})


const launcher = fileURLToPath(new URL('../../demo/migration-run.sh', import.meta.url))

test('cutover waits for the final member read and the launcher consumes its production milestones', async t => {
  const record = { about: 'Fictional profile' }
  const bytes = Buffer.from('fixture media')
  const operations = []
  const output = []
  let failFinalRead = true
  t.mock.method(console, 'log', line => output.push(line))
  t.mock.method(globalThis, 'fetch', async request => {
    const url = new URL(request)
    const key = url.searchParams.get('rkey') ?? url.searchParams.get('cid')
    operations.push(key)
    if (key === 'mp4' && failFinalRead) return new Response(null, { status: 503 })
    return url.pathname.endsWith('.getRecord') ? Response.json({ value: record }) : new Response(bytes)
  })
  const fixture = {
    home: homes.b, did, space: spaceUri(did, 'member-profile'),
    records: [['profile', 'self', record], ['listing', 'listing', record]],
    blobs: [['png', bytes], ['mp4', bytes]],
    readerHeaders: async () => ({}),
    recordProof: async () => ({ acceptSignature: 'fixture-proof', verify: async () => {} }),
    report: () => operations.push('member reads verified'),
    deactivateSource: async () => operations.push('deactivate'),
  }
  const reads = ['self', 'listing', 'png', 'mp4']
  await assert.rejects(cutover(fixture), /Rowan's read of blob mp4/)
  assert.deepEqual(operations, reads)
  assert.deepEqual(output, [])

  failFinalRead = false
  operations.length = 0
  await cutover(fixture)
  assert.deepEqual(operations, [...reads, 'member reads verified', 'deactivate'])
  assert.equal(output.length, 2)
  const [member, source] = output
  const cases = [
    { name: 'ordered', output, scenario: 0, launcher: 0 },
    { name: 'failure after cutover', output, scenario: 17, launcher: 17, error: /scenario error/ },
    { name: 'reversal', output: [source, member], scenario: 0, launcher: 1, error: /before deactivating/ },
    { name: 'missing source', output: [member], scenario: 0, launcher: 1, error: /without both cutover milestones/ },
    { name: 'startup failure', output: [], scenario: 19, launcher: 19, error: /scenario error/ },
    ...(process.platform === 'linux' ? [
      { name: 'stdout failure', output, scenario: 0, launcher: 1, fullOutput: true, error: /Could not write account-migration scenario output/ },
    ] : []),
  ]
  const temp = mkdtempSync(join(tmpdir(), 'odp-migration-launcher-test-'))
  try {
    for (const expected of cases) {
      const full = expected.fullOutput ? openSync('/dev/full', 'w') : undefined
      let result
      try {
        result = spawnSync('bash', ['-c', `
        docker() {
          case "$1 $2" in
            'info --format') echo rootless ;;
            'compose version'|'image inspect') ;;
            'network inspect') echo true ;;
            'compose --progress')
              case "\${8}" in
                config) echo pinned-test-image ;;
                up|down) ;;
                run)
                  printf 'Changed human-readable progress text\n%s\n' "$TEST_SCENARIO_OUTPUT"
                  return "$TEST_SCENARIO_STATUS"
                  ;;
                *) return 99 ;;
              esac
              ;;
            *) return 99 ;;
          esac
        }
        export -f docker
        exec bash "$1"
        `, 'launcher-test', launcher], {
          encoding: 'utf8', timeout: 10_000, stdio: ['ignore', full ?? 'pipe', 'pipe'],
          env: { ...process.env, TMPDIR: temp, TEST_SCENARIO_OUTPUT: expected.output.join('\n'), TEST_SCENARIO_STATUS: String(expected.scenario) },
        })
      } finally {
        if (full !== undefined) closeSync(full)
      }
      assert.ifError(result.error)
      assert.equal(result.status, expected.launcher, `${expected.name}: ${result.stderr}`)
      if (expected.error) assert.match(result.stderr, expected.error, expected.name)
      else assert.equal(result.stderr, '', expected.name)
      if (expected.scenario || expected.fullOutput) assert.doesNotMatch(result.stderr, /cutover milestones|before deactivating/, expected.name)
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
