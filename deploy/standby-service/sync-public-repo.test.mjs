import assert from 'node:assert/strict'
import http from 'node:http'
import { test } from 'node:test'
import { confirmedPatch, publicRepoState, syncEnrollment } from './sync.mjs'

const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'

async function home(handler) {
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { pds: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) }
}
const answers = (status, body) => (req, res) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }

test('an unchanged Space is not "current" while the public repository moved', async () => {
  const server = await home(answers(200, { cid: 'x', rev: 'new-rev' }))
  try {
    assert.equal(await publicRepoState(server.pds, did, { last_repo_rev: 'old-rev' }), 'moved')
    assert.equal(await publicRepoState(server.pds, did, { last_repo_rev: 'new-rev' }), 'current')
    // a repository that was never copied but exists is "moved": it is fetched
    assert.equal(await publicRepoState(server.pds, did, { last_repo_rev: null }), 'moved')
  } finally { await server.close() }
})

test('an account with no public repository is current, but one that had a copy is not confirmed', async () => {
  const server = await home(answers(400, { error: 'RepoNotFound', message: 'no such repo' }))
  try {
    assert.equal(await publicRepoState(server.pds, did, { last_repo_rev: null }), 'none')
    assert.equal(await publicRepoState(server.pds, did, { last_repo_rev: 'old-rev' }), 'unknown')
  } finally { await server.close() }
})

test('a revision that cannot be read never confirms the copy', async () => {
  const states = [
    { status: 500, body: { error: 'InternalServerError' } },
    { status: 429, body: { error: 'RateLimitExceeded' } },
    { status: 403, body: { error: 'Forbidden' } },
    { status: 200, body: { rev: '' } },
  ]
  let broken
  for (const { status, body } of states) {
    broken = await home(answers(status, body))
    try { assert.equal(await publicRepoState(broken.pds, did, { last_repo_rev: null }), 'unknown') } finally { await broken.close() }
  }
  // nothing listens there any more
  assert.equal(await publicRepoState(broken.pds, did, { last_repo_rev: 'old-rev' }), 'unknown')
})

test('only a known state advances the "confirmed current" time', () => {
  assert.deepEqual(confirmedPatch('current', 5), { last_ok_at: 5 })
  assert.deepEqual(confirmedPatch('none', 5), { last_ok_at: 5 })
  assert.deepEqual(confirmedPatch('unknown', 5), {})
})

test('a slow member does not block a second and the sync pool bounds concurrent work', async () => {
  const enrollments = ['a', 'b', 'c'].map(letter => ({ did: `did:plc:${letter.repeat(24)}`, status: 'active' }))
  const publicPds = 'https://standby.example'
  const [first, second, third] = enrollments
  const firstStarted = Promise.withResolvers()
  const secondStarted = Promise.withResolvers()
  const finishFirst = Promise.withResolvers()
  const finishSecond = Promise.withResolvers()
  const requests = []
  const server = await home(async (req, res) => {
    requests.push(req.url)
    if (req.url === `/${first.did}`) { firstStarted.resolve(); await finishFirst.promise }
    if (req.url === `/${second.did}`) { secondStarted.resolve(); await finishSecond.promise }
    answers(200, { service: [{ id: '#atproto_pds', serviceEndpoint: publicPds }] })(req, res)
  })
  const ctx = {
    store: { get: did => enrollments.find(e => e.did === did) },
    config: { plcUrl: server.pds, publicPds },
  }
  try {
    const one = syncEnrollment(ctx, first)
    assert.equal(syncEnrollment(ctx, first), one)
    const two = syncEnrollment(ctx, second)
    const three = syncEnrollment(ctx, third)
    await Promise.all([firstStarted.promise, secondStarted.promise])
    assert.equal(requests.length, 2)
    finishSecond.resolve()
    await Promise.all([two, three])
    assert.equal(requests[2], `/${third.did}`)
    finishFirst.resolve()
    await one
  } finally {
    finishFirst.resolve()
    finishSecond.resolve()
    await server.close()
  }
})
