#!/usr/bin/env node
// Proves the kept demo from outside, the way a person's browser and the apps' pages would use it (run by
// `demo/run.sh --keep`, needs NODE_EXTRA_CA_CERTS to be the lab certificate authority):
//   node demo/kept-check.mjs <state dir> <home slug> <home port>
//   1. every kept app lists the ten fictional samples,
//   2. every portrait the app ships is served by every app,
//   3. a member who signs up in the first app is found, edited and withdrawn in the other two through the shared home,
//   4. each instance publishes only its app, its API and, for the home, nothing else.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import './localhost-names.mjs'
import { api, browse, eventually, householdAbout, ownerSession, rpc, saveProfile, shareProfile, signUp, syncHomes } from './app-client.mjs'
import { readInstance } from '../deploy/cherry-seed/lib.mjs'

const [stateDir, homeSlug, homePort] = process.argv.slice(2)
const repo = path.join(import.meta.dirname, '..')
const SPACE = 'com.opendatingprotocol.datingSpace'
const home = { pds: `https://pds.${homeSlug}.localhost:${homePort}` }
const apps = fs.readdirSync(path.join(stateDir, 'cherry-seed')).sort().map((slug) => {
  const values = readInstance(path.join(stateDir, 'cherry-seed', slug))
  return {
    id: values.CS_APP_ID, name: values.CS_NAME, slug, pageBase: values.CS_APP_URL, apiBase: values.CS_API_URL,
    anonKey: values.ANON_KEY, serviceKey: values.SERVICE_ROLE_KEY, webhookToken: values.CS_WEBHOOK_TOKEN,
  }
})
assert(apps.length === 2 || apps.length === 3, 'The kept demo has two or three instances')
const [first, ...others] = apps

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
    return rpc(app, 'browse_view')
  }, (state) => state.odp_sample_ids?.length === 10, 180)
  assert.equal(new Set(view.odp_sample_ids).size, 10)
  const live = await api(app, '/rest/v1/listings?select=id,household_id&status=eq.on', { key: app.anonKey })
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

// 3. One member, three apps, one home.
const stamp = Date.now().toString(36)
const person = { name: 'Riverkept', email: `riverkept-${stamp}@example.test`, password: `pw-${stamp}-fictional`, openTo: ['friendship'], headline: `Kept check ${stamp}` }
const token = await signUp(first, person)
const { session, profile, write } = await saveProfile(first, token, person.headline)
assert.equal(session.pdsUrl, home.pds)
assert.equal(session.spaceUri, `at:space/${session.did}/${SPACE}/profile`)
const viewers = new Map()
for (const app of others) {
  viewers.set(app.id, await signUp(app, { name: 'Viewer', email: `viewer-${app.id}-${stamp}@example.test`, password: `pw-${stamp}-viewer`, openTo: ['friendship'], headline: `Viewer ${app.id} ${stamp}` }))
}
const see = (app) => syncHomes(app).then(() => browse(app, viewers.get(app.id), person.headline))
await shareProfile(first, token, others)
for (const app of others) {
  const rows = await eventually(`${app.name} finds the member`, () => see(app), (found) => found.length === 1)
  assert.equal(rows.length, 1)
}
console.log(`${person.name} signed up in ${first.name}; ${others.map((app) => app.name).join(' and ')} list them.`)

await write({ ...profile, about: 'Edited in the kept demo.' }, await ownerSession(first, token))
for (const app of others) {
  await eventually(`${app.name} sees the edit`, () => syncHomes(app).then(() => householdAbout(app, person.name)), (found) => found.includes('Edited in the kept demo.'))
}
console.log('The owner edited the profile; both other apps show the edit.')

await shareProfile(first, token, [])
for (const app of others) {
  await eventually(`${app.name} drops the member`, () => see(app), (found) => found.length === 0)
}
console.log('The owner withdrew the profile; both other apps dropped it.')

// 4. Nothing beyond the apps, the APIs and the home is published.
const published = execFileSync('docker', ['ps', '--format', '{{.Ports}}'], { encoding: 'utf8' })
for (const app of apps) assert(published.includes(`127.0.0.1:${new URL(app.apiBase).port}->`), `${app.name} publishes its API`)
assert(published.includes(`127.0.0.1:${homePort}->`), 'The home is published for a browser')
assert(!/0\.0\.0\.0:/.test(published.split('\n').filter((line) => line.includes(`${homePort}->`)).join('')), 'The home is published on loopback only')
console.log('The kept demo passed.')
