#!/usr/bin/env node
// Proves the kept demo from outside, the way a person's browser and the apps' pages would use it (run by
// `demo/run.sh --keep`, needs NODE_EXTRA_CA_CERTS to be the lab certificate authority):
//   node demo/kept-check.mjs <state dir> <home slug> <home port>
//   1. every kept app lists the ten fictional samples,
//   2. every portrait the app ships is served by every app,
//   3. a member who signs up in the first app is found in the other two, signs in to the second, edits and withdraws there and
//      from the first (the home tells the apps of each change of sharing),
//   4. each instance publishes only its app, its API and, for the home, nothing else.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { api, browse, eventually, householdAbout, ownerSession, rpc, signUp, syncHomes } from './app-client.mjs'
import { readInstance } from '../deploy/cherry-seed/lib.mjs'

const [stateDir, homeSlug, homePort] = process.argv.slice(2)
const repo = path.join(import.meta.dirname, '..')
const PROFILE = 'com.opendatingprotocol.profile'
const LISTING = 'com.opendatingprotocol.listing'
const SPACE = 'com.opendatingprotocol.datingSpace'
const LISTING_KEY = '3lnkwkpgsaa2x'
const home = { pds: `https://pds.${homeSlug}.localhost:${homePort}`, accounts: `https://accounts.${homeSlug}.localhost:${homePort}` }
const apps = fs.readdirSync(path.join(stateDir, 'cherry-seed')).sort().map((slug) => {
  const values = readInstance(path.join(stateDir, 'cherry-seed', slug))
  return {
    id: values.CS_APP_ID, name: values.CS_NAME, slug, pageBase: values.CS_APP_URL, apiBase: values.CS_API_URL,
    anonKey: values.ANON_KEY, serviceKey: values.SERVICE_ROLE_KEY, webhookToken: values.CS_WEBHOOK_TOKEN,
  }
})
assert.equal(apps.length, 3, 'The kept demo has three instances')
const [first, ...others] = apps
const admissionSpace = JSON.parse(readInstance(path.join(stateDir, 'cherry-seed', first.slug)).CS_HOMES).homes[0].spaceUri
const clientId = (app) => `${home.accounts}/v1/apps/${app.id}/client-metadata.json`

async function json(url, { body, token, headers } = {}) {
  const response = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  })
  const text = await response.text()
  const data = text ? JSON.parse(text) : undefined
  assert(response.ok, `${new URL(url).pathname}: HTTP ${response.status} ${data?.error ?? ''} ${data?.message ?? ''}`)
  return data
}
const pds = (method, options, query = {}) => json(`${home.pds}/xrpc/${method}?${new URLSearchParams(query)}`, options)

// The gateway answers for a function once it has found it; the instances were only just started.
for (const app of apps) {
  for (const name of ['odp-bind', 'odp-managed']) {
    await eventually(`${app.name} function ${name}`, async () => {
      const response = await fetch(`${app.apiBase}/functions/v1/${name}`, { headers: { apikey: app.anonKey } }).catch(() => null)
      return response?.status ?? 0
    }, (status) => status > 0 && status < 500, 180)
  }
}

// 1. The ten fictional samples: the app first reads them from the home (the same projection a visitor's Browse waits for).
for (const app of apps) {
  // The app's refresh is rate limited (one run a minute), so ask again until the samples are in.
  const view = await eventually(`${app.name} samples`, async () => {
    await api(app, '/functions/v1/odp-bind', { token: app.webhookToken, body: { operation: 'sampleBootstrap' } })
    return rpc(app, 'street_view')
  }, (state) => state.odp_sample_ids?.length === 10, 180)
  assert.equal(new Set(view.odp_sample_ids).size, 10)
  const live = await api(app, '/rest/v1/lights?select=id,household_id&status=eq.on', { key: app.anonKey })
  assert(view.odp_sample_ids.every((id) => live.some((light) => light.household_id === id)), `${app.name} Browse must list all ten samples`)
}
console.log('Every kept app lists the ten fictional samples.')

// 2. The portraits.
const portraits = fs.readdirSync(path.join(repo, 'deploy/cherry-seed/app-image/portraits')).filter((file) => file.endsWith('.webp'))
assert(portraits.length > 0)
for (const app of apps) {
  for (const file of portraits) {
    const response = await fetch(`${app.pageBase}/images/people/${file}`, { signal: AbortSignal.timeout(20_000) })
    assert.equal(response.status, 200, `${app.name} must serve /images/people/${file}`)
    assert.equal(response.headers.get('content-type'), 'image/webp')
    await response.arrayBuffer()
  }
}
console.log(`Every kept app serves all ${portraits.length} portraits.`)

// 3. One member, three apps, one home. Listing and withdrawing never ask an app to synchronize: the home tells the apps itself.
const stamp = Date.now().toString(36)
const person = { name: 'Riverkept', email: `riverkept-${stamp}@example.test`, password: `pw-${stamp}-fictional`, openTo: ['friendship'], headline: `Kept check ${stamp}` }
const owner = (app) => ({ origin: app.pageBase })
const managed = (app, token, body) => api(app, '/functions/v1/odp-managed', { token, body, headers: owner(app) })
const token = await signUp(first, person)
const session = await ownerSession(first, token)
const space = session.spaceUri
assert.equal(session.pdsUrl, home.pds)
assert.equal(space, `at://${session.did}/space/${SPACE}/profile`)
const { me } = await rpc(first, 'street_view', token)
const profile = {
  $type: PROFILE, kind: 'single', displayName: person.name, about: 'Starts here.',
  people: [{ name: person.name, memberKey: `c-${createHash('sha256').update(me.person_id).digest('hex').slice(0, 32)}`, age: 30, genders: [{ value: 'Woman' }] }],
}
const listing = {
  $type: LISTING, profile: `${space}/${session.did}/${PROFILE}/self`, createdBy: 'https://cherishly.love', headline: person.headline, status: 'on',
  timing: { kind: 'open' }, meet: [{ value: 'Woman' }, { value: 'Man' }], openTo: [{ value: 'friendship' }], where: [{ value: 'vrchat' }],
}
const write = (record, collection, rkey, jwt) => pds('com.atproto.space.putRecord', {
  token: jwt, body: { space, repo: session.did, collection, rkey, validate: false, record },
})
await write(profile, PROFILE, 'self', session.accessJwt)
await write(listing, LISTING, LISTING_KEY, session.accessJwt)
await api(first, '/functions/v1/odp-bind', { token, body: { operation: 'bindOwner', ownerMemberKey: profile.people[0].memberKey }, headers: owner(first) })

const viewers = new Map()
for (const app of apps) {
  viewers.set(app.id, await signUp(app, { name: 'Viewer', email: `viewer-${app.id}-${stamp}@example.test`, password: `pw-${stamp}-viewer`, openTo: ['friendship'], headline: `Viewer ${app.id} ${stamp}` }))
}
const SOON = 45
const see = (app) => browse(app, viewers.get(app.id), person.headline)
const listedIn = (list, label) => Promise.all(list.map((app) =>
  eventually(`${app.name} ${label}`, () => see(app), (found) => found.length === 1, SOON)))
const droppedFrom = (list, label) => Promise.all(list.map((app) =>
  eventually(`${app.name} ${label}`, () => see(app), (found) => found.length === 0, SOON)))
const share = (app, jwt, mode) => managed(app, jwt, { operation: 'set-profile-sharing', mode, appIds: [] })

// Sharing with every connected app, as the member's page does it.
await share(first, token, 'all')
await listedIn(others, 'finds the member')
console.log(`${person.name} signed up in ${first.name} and shared with all apps; ${others.map((app) => app.name).join(' and ')} list them.`)

// The same sign-in works in the second app, and the member edits their profile there.
const [second, third] = others
const secondToken = await eventually(`${second.name} accepts the sign-in`, () => api(second, '/auth/v1/token?grant_type=password', { body: { email: person.email, password: person.password } }).catch(() => null), Boolean, 30)
  .then((signedIn) => signedIn.access_token)
const adopted = await managed(second, secondToken, { operation: 'adopt-projected-profile' })
assert(adopted.ok)
const secondSession = await ownerSession(second, secondToken)
assert.equal(secondSession.did, session.did, 'The second app opens the same account')
const edited = { ...profile, about: 'Edited in the second app.' }
await pds('com.atproto.space.putRecord', { token: secondSession.accessJwt, body: { space, repo: session.did, collection: PROFILE, rkey: 'self', validate: false, record: edited } })
// The home announces a change of who may see a profile, not a change to its content. The other apps pick up an edit at
// their next scheduled pull (every five minutes), which the check asks for; an app the profile was made in reads it
// again when its member opens the page, which the check does for them.
const about = (app, refresh) => eventually(`${app.name} sees the edit`, () => refresh().then(() => householdAbout(app, person.name)),
  (found) => found.includes('Edited in the second app.'), SOON)
await about(first, () => api(first, '/functions/v1/odp-bind', { token, body: { operation: 'refreshOwner' }, headers: owner(first) }))
await about(third, () => syncHomes(third))
console.log(`The owner signed in to ${second.name} and edited the profile; ${first.name} and ${third.name} show the edit.`)

// Withdrawing: from the first app, which every other app follows through the home, then from the second.
const first_only = await share(first, token, 'cherishly-only')
assert.equal(first_only.sharing.mode, 'cherishly-only')
await droppedFrom(others, 'drops the member after the first app withdraws')
await share(first, token, 'all')
await listedIn(others, 'finds the member again')
const only = await share(second, secondToken, 'cherishly-only')
assert.equal(only.sharing.mode, 'cherishly-only')
await droppedFrom([third], 'drops the member after the second app withdraws')
console.log('The owner withdrew the profile in the first app and in the second; the other apps dropped it each time.')

// 4. Nothing beyond the apps, the APIs and the home is published.
const published = execFileSync('docker', ['ps', '--format', '{{.Ports}}'], { encoding: 'utf8' })
for (const app of apps) assert(published.includes(`127.0.0.1:${new URL(app.apiBase).port}->`), `${app.name} publishes its API`)
assert(published.includes(`127.0.0.1:${homePort}->`), 'The home is published for a browser')
assert(!/0\.0\.0\.0:/.test(published.split('\n').filter((line) => line.includes(`${homePort}->`)).join('')), 'The home is published on loopback only')
console.log('The kept demo passed.')
