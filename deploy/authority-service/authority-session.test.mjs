// The authority session module on its own, with a fake clock and fake PDS calls.
import test from 'node:test'
import assert from 'node:assert/strict'
import { authoritySessions, isAuthRefusal, jwtExpiry } from './authority-session.mjs'

const jwt = (exp) => `h.${Buffer.from(JSON.stringify(exp === undefined ? {} : { exp })).toString('base64url')}.s`
const refusal = (status, error) => Object.assign(new Error('refused'), { upstream: { status, error } })

function setup({ ttl = 3600, refreshTtl = 86400 } = {}) {
  const clock = { t: 1_000_000_000_000 }
  const calls = { signIn: 0, refresh: 0, refreshWith: [] }
  const state = { signIn: null, refresh: null }
  const sec = () => Math.floor(clock.t / 1000)
  const sessions = authoritySessions({
    now: () => clock.t,
    async signIn() {
      calls.signIn += 1
      if (state.signIn) await state.signIn()
      return { accessJwt: jwt(sec() + ttl), refreshJwt: jwt(sec() + refreshTtl) }
    },
    async refresh(token) {
      calls.refresh += 1
      calls.refreshWith.push(token)
      if (state.refresh) await state.refresh()
      return { accessJwt: jwt(sec() + ttl), refreshJwt: jwt(sec() + refreshTtl) }
    },
  })
  return { clock, calls, state, sessions }
}
const seen = (sessions) => sessions.use(async (token) => token)

test('one sign-in is reused while the access token is valid', async () => {
  const { calls, sessions, clock } = setup()
  const first = await seen(sessions)
  clock.t += 3000_000
  assert.equal(await seen(sessions), first)
  assert.equal(calls.signIn, 1)
  assert.equal(calls.refresh, 0)
})

test('a minute before the access token ends it is renewed with the refresh token, not the password', async () => {
  const { calls, sessions, clock } = setup({ ttl: 600 })
  const first = await seen(sessions)
  clock.t += 539_000
  assert.equal(await seen(sessions), first)
  clock.t += 2000
  const second = await seen(sessions)
  assert.notEqual(second, first)
  assert.equal(calls.signIn, 1)
  assert.equal(calls.refresh, 1)
  assert.equal(calls.refreshWith.length, 1)
})

test('the password is used again only when the refresh is refused', async () => {
  const { calls, sessions, clock, state } = setup({ ttl: 600 })
  await seen(sessions)
  clock.t += 700_000
  state.refresh = async () => { throw refusal(400, 'ExpiredToken') }
  await seen(sessions)
  assert.equal(calls.refresh, 1)
  assert.equal(calls.signIn, 2)
})

test('an expired refresh token is not even tried', async () => {
  const { calls, sessions, clock } = setup({ ttl: 600, refreshTtl: 1200 })
  await seen(sessions)
  clock.t += 1_300_000
  await seen(sessions)
  assert.equal(calls.refresh, 0)
  assert.equal(calls.signIn, 2)
})

test('when the PDS cannot be reached for the refresh, the session is kept and the password stays unused', async () => {
  const { calls, sessions, clock, state } = setup({ ttl: 600 })
  const first = await seen(sessions)
  clock.t += 570_000 // inside the last minute: still valid, due for renewal
  state.refresh = async () => { throw new Error('connection refused') }
  assert.equal(await seen(sessions), first)
  clock.t += 40_000 // now really expired: the error comes through
  await assert.rejects(seen(sessions), /connection refused/)
  state.refresh = null
  await seen(sessions)
  assert.equal(calls.signIn, 1)
})

test('parallel requests share one sign-in and one refresh', async () => {
  const { calls, sessions, clock, state } = setup({ ttl: 600 })
  state.signIn = () => new Promise((r) => setTimeout(r, 30))
  const tokens = await Promise.all(Array.from({ length: 10 }, () => seen(sessions)))
  assert.equal(new Set(tokens).size, 1)
  assert.equal(calls.signIn, 1)
  clock.t += 700_000
  state.refresh = () => new Promise((r) => setTimeout(r, 30))
  await Promise.all(Array.from({ length: 10 }, () => seen(sessions)))
  assert.equal(calls.refresh, 1)
  assert.equal(calls.signIn, 1)
})

test('a failed sign-in is not kept', async () => {
  const { calls, sessions, state } = setup()
  state.signIn = async () => { throw refusal(401, 'AuthenticationRequired') }
  await assert.rejects(seen(sessions))
  await assert.rejects(seen(sessions))
  assert.equal(calls.signIn, 2)
  state.signIn = null
  await seen(sessions)
  await seen(sessions)
  assert.equal(calls.signIn, 3)
})

test('a token the PDS refuses is renewed with the refresh token and the call is made exactly once more', async () => {
  const { calls, sessions, state } = setup()
  const used = []
  let n = 0
  const result = await sessions.use(async (token) => {
    used.push(token)
    n += 1
    if (n === 1) throw refusal(400, 'ExpiredToken')
    return 'ok'
  })
  assert.equal(result, 'ok')
  assert.equal(calls.signIn, 1)
  assert.equal(calls.refresh, 1)
  // the same token string can repeat when the clock is fake, so count the calls instead
  assert.equal(used.length, 2)

  let attempts = 0
  await assert.rejects(sessions.use(async () => { attempts += 1; throw refusal(401, 'AuthenticationRequired') }), (e) => isAuthRefusal(e))
  assert.equal(attempts, 2)

  // Only when the PDS refuses the refresh token as well is the password used.
  const refusedOnce = () => { let first = true; return async () => { if (first) { first = false; throw refusal(401) } return 'ok' } }
  state.refresh = async () => { throw refusal(400, 'ExpiredToken') }
  assert.equal(await sessions.use(refusedOnce()), 'ok')
  assert.equal(calls.signIn, 2)
  // A PDS that cannot be reached for the refresh: an error, no password, and the refused token is not used again.
  state.refresh = async () => { throw new Error('connection refused') }
  await assert.rejects(sessions.use(refusedOnce()), /connection refused/)
  await assert.rejects(seen(sessions), /connection refused/)
  assert.equal(calls.signIn, 2)
  state.refresh = null
  await seen(sessions)
  assert.equal(calls.signIn, 2)
})

test('an error that is not a refusal of the token is not retried', async () => {
  const { calls, sessions } = setup()
  let attempts = 0
  await assert.rejects(sessions.use(async () => { attempts += 1; throw refusal(500) }))
  await assert.rejects(sessions.use(async () => { attempts += 1; throw refusal(400, 'InvalidRequest') }))
  assert.equal(attempts, 2)
  assert.equal(calls.signIn, 1)
})

test('parallel calls that all hit a refused token share one renewal', async () => {
  const { calls, sessions, state } = setup()
  await seen(sessions)
  state.refresh = () => new Promise((r) => setTimeout(r, 30))
  // every caller starts with the old session and is refused once
  const flags = new Map()
  const results = await Promise.all(Array.from({ length: 6 }, (_, i) => sessions.use(async (token) => {
    if (!flags.has(i)) { flags.set(i, true); throw refusal(401) }
    return token
  })))
  assert.equal(results.length, 6)
  assert.equal(calls.refresh, 1)
  assert.equal(calls.signIn, 1)
})

test('an access token without a readable exp is trusted only a short time', async () => {
  const clock = { t: 1_000_000_000_000 }
  let signIns = 0
  const sessions = authoritySessions({
    now: () => clock.t,
    async signIn() { signIns += 1; return { accessJwt: 'opaque', refreshJwt: 'opaque-refresh' } },
    async refresh() { return { accessJwt: 'opaque2', refreshJwt: 'opaque-refresh' } },
  })
  assert.equal(await seen(sessions), 'opaque')
  clock.t += 20_000
  assert.equal(await seen(sessions), 'opaque')
  clock.t += 20_000
  assert.equal(await seen(sessions), 'opaque2')
  assert.equal(signIns, 1)
})

test('jwtExpiry reads exp without verifying and gives null for anything unreadable', () => {
  assert.equal(jwtExpiry(jwt(123)), 123000)
  for (const bad of [undefined, 'x', 'a.b.c', jwt(undefined), `a.${Buffer.from('{"exp":"x"}').toString('base64url')}.c`]) assert.equal(jwtExpiry(bad), null)
})
