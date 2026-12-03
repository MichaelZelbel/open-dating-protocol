import fs from 'node:fs'

// Probe behind demo/alpha-swap-run.sh. Phase "write" runs against the Spaces alpha image, phase "read" against the
// beta image started on the same data directory. Every name is fictional and lives in a private identity directory.
const PDS = 'http://pds:3000'
const PLC = 'http://plc:3000'
const SPACE_TYPE = 'com.opendatingprotocol.datingSpace'
const PROFILE = 'com.opendatingprotocol.profile'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=', 'base64')
const admin = { authorization: `Basic ${Buffer.from(`admin:${process.env.ODP_SWAP_ADMIN}`).toString('base64')}` }

async function call(nsid, { query, body, token, headers, raw } = {}) {
  const h = new Headers(headers)
  if (token) h.set('authorization', `Bearer ${token}`)
  if (body !== undefined && !Buffer.isBuffer(body) && !h.has('content-type')) h.set('content-type', 'application/json')
  const response = await fetch(`${PDS}/xrpc/${nsid}${query ? `?${new URLSearchParams(query)}` : ''}`, {
    method: body === undefined ? 'GET' : 'POST', headers: h,
    body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body), signal: AbortSignal.timeout(30_000),
  })
  const bytes = Buffer.from(await response.arrayBuffer())
  if (raw) return { status: response.status, bytes }
  const text = bytes.toString('utf8')
  const data = text ? JSON.parse(text) : undefined
  if (!response.ok) throw new Error(`${nsid}: HTTP ${response.status} ${data?.error ?? ''} ${data?.message ?? ''}`)
  return data
}
const show = (label, value) => console.log(`  ${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`.slice(0, 400))
const attempt = async (label, fn) => { try { show(label, await fn()) } catch (error) { show(label, `refused (${error.message})`) } }
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(url, seconds) {
  const end = Date.now() + seconds * 1000
  while (Date.now() < end) { try { if ((await fetch(url, { signal: AbortSignal.timeout(2000) })).ok) return true } catch {} await wait(500) }
  return false
}

// The identity directory starts after its database; a signup that reaches it first fails (issue #75).
if (!await until(`${PLC}/_health`, 90)) throw new Error('the identity directory did not start')
const phase = process.env.ODP_SWAP_PHASE
const healthy = await until(`${PDS}/xrpc/_health`, phase === 'write' ? 90 : 60)
const health = await fetch(`${PDS}/xrpc/_health`).then(async r => `HTTP ${r.status} ${await r.text()}`).catch(error => error.message)
console.log(`${phase}: the PDS reports ${health}`)

if (phase === 'write') {
  if (!healthy) throw new Error('the alpha PDS did not start')
  const invite = (await call('com.atproto.server.createInviteCode', { headers: admin, body: { useCount: 1 } })).code
  const account = await call('com.atproto.server.createAccount', { body: { handle: 'wren.pds.odp.test', email: 'wren@example.test', password: process.env.ODP_SWAP_PASSWORD, inviteCode: invite } })
  const alphaSpace = `at://${account.did}/space/${SPACE_TYPE}/profile`
  const token = account.accessJwt
  await call('com.atproto.space.createSpace', { token, body: { spaceType: SPACE_TYPE, skey: 'profile', policy: { $type: 'com.atproto.memberspace.policy', publicRead: true, publicWrite: false, allowedApps: [] } } })
  const photo = (await call('com.atproto.repo.uploadBlob', { token, headers: { 'content-type': 'image/png' }, body: png })).blob
  await call('com.atproto.space.putRecord', { token, body: { space: alphaSpace, repo: account.did, collection: PROFILE, rkey: 'self', validate: false, record: { $type: PROFILE, displayName: 'Example: Wren', images: [{ image: photo }], example: true } } })
  await call('com.atproto.repo.putRecord', { token, body: { repo: account.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', displayName: 'Example: Wren (public)' } } })
  fs.writeFileSync(process.env.ODP_SWAP_STATE, JSON.stringify({ did: account.did, alphaSpace, photo: photo.ref.$link }))
  console.log(`write: the alpha home holds ${account.did} with a public profile, a private Space, a record and a photo`)
} else {
  const state = JSON.parse(fs.readFileSync(process.env.ODP_SWAP_STATE, 'utf8'))
  const betaSpace = state.alphaSpace.replace(/^at:\/\/([^/]+)\/space\/(.+)$/, 'at:space/$1/$2')
  if (!healthy) {
    console.log('RESULT: the beta image never became healthy on the alpha data directory, so nothing could be read; an in-place image swap is not possible.')
  } else {
    let token
    await attempt('sign in with the alpha-era account', async () => { token = (await call('com.atproto.server.createSession', { body: { identifier: state.did, password: process.env.ODP_SWAP_PASSWORD } })).accessJwt; return 'ok' })
    await attempt('public profile', () => call('com.atproto.repo.getRecord', { query: { repo: state.did, collection: 'app.bsky.actor.profile', rkey: 'self' } }).then(r => r.value.displayName))
    for (const [label, space] of [['beta-form address', betaSpace], ['alpha-form address', state.alphaSpace]]) {
      await attempt(`private record by ${label}`, () => call('com.atproto.space.getRecord', { token, query: { space, repo: state.did, collection: PROFILE, rkey: 'self' } }).then(r => r.value.displayName))
    }
    await attempt('private photo', () => call('com.atproto.space.getBlob', { token, query: { space: betaSpace, repo: state.did, cid: state.photo }, raw: true }).then(r => `HTTP ${r.status}, ${r.bytes.length} bytes`))
    console.log('RESULT: the beta image runs on the alpha data directory; see the answers above for what stayed readable.')
  }
}
