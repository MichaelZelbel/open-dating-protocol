#!/usr/bin/env node
// Helpers run.sh uses to set up the kept demo's one shared home (lab only). Prints no secret.
//   partners <config dir> <state dir>...   writes the home's partners file and the feed tokens it registers
//   edge-names <state dir>   gives the app and its API the chat lab's https names
//   settings <state dir> <home slug> <home port> <space uri>   points one instance at the shared home
//   sample-sql <sample host>   reads the home's space.json on stdin; prints the SQL that registers its ten samples
import fs from 'node:fs'
import path from 'node:path'
import { partnerEntry, readInstance, renderEnv, sharedHomeSettings } from '../deploy/cherry-seed/lib.mjs'

const [command, ...args] = process.argv.slice(2)
if (command === 'partners') {
  const [configDir, ...stateDirs] = args
  const partners = {}
  const feedTokens = {}
  for (const dir of stateDirs) {
    const values = readInstance(dir)
    // The home reaches an app by its lab names; the app's own https origin is the one the lab's names give it.
    partners[values.CS_APP_ID] = partnerEntry({ ...values, CS_APP_URL: `https://${values.CS_APP_ID}.odp.lab`, CS_API_URL: `https://supabase-${values.CS_SLUG}.odp.test:8443` })
    feedTokens[values.CS_APP_ID] = values.CS_FEED_TOKEN
  }
  fs.writeFileSync(path.join(configDir, 'partners.json'), JSON.stringify(partners, null, 2) + '\n', { mode: 0o644 })
  fs.writeFileSync(path.join(configDir, 'feed-tokens.json'), JSON.stringify(feedTokens) + '\n', { mode: 0o644 })
} else if (command === 'edge-names') {
  // The chat lab's edge: the app and its API are reached at https names with no port, from the start (the gateway, the login
  // service and the page all read these two when they are made).
  const [dir] = args
  const values = readInstance(dir)
  fs.writeFileSync(path.join(dir, 'instance.env'), renderEnv({ ...values, CS_APP_URL: `https://${values.CS_APP_ID}.odp.lab`, CS_API_URL: `https://api.${values.CS_APP_ID}.odp.test` }), { mode: 0o600 })
} else if (command === 'edge-jobs') {
  // The apps' once-a-minute job, which the chat lab's edge runs (demo/lab-edge.mjs): <state dir>:<gateway port> for every app.
  console.log(JSON.stringify(args.map(arg => {
    const [dir, port] = [arg.slice(0, arg.lastIndexOf(':')), arg.slice(arg.lastIndexOf(':') + 1)]
    const values = readInstance(dir)
    return { to: `supabase-${values.CS_SLUG}.odp.test:${port}`, anon: values.ANON_KEY, key: values.CS_CHAT_COPIES_KEY }
  })))
} else if (command === 'settings') {
  const [dir, slug, port, spaceUri] = args
  const values = readInstance(dir)
  // The chat lab's edge (demo/lab-edge.mjs) gives every name a plain https address; the app's own address and API follow it.
  const edge = process.env.KEPT_PDS_HOST ? { pdsHost: process.env.KEPT_PDS_HOST, accountsHost: process.env.KEPT_ACCOUNTS_HOST } : {}
  const settings = sharedHomeSettings(values, { slug, port, spaceUri, ...edge })
  // Besides its primary home, the app reads the profiles its home's other apps share with it (the home's profile directory).
  const [home] = JSON.parse(settings.CS_HOMES).homes
  const profileHomes = [{ accounts: home.accountsUrl, appId: values.CS_APP_ID, feedToken: values.CS_FEED_TOKEN, pdsOrigins: [home.pdsUrl], appJwk: home.appJwk }]
  fs.writeFileSync(path.join(dir, 'instance.env'), renderEnv({ ...values, ...settings, CS_PROFILE_HOMES: JSON.stringify(profileHomes) }), { mode: 0o600 })
} else if (command === 'sample-sql') {
  const [host] = args
  const { spaceUri, samples } = JSON.parse(fs.readFileSync(0, 'utf8'))
  if (samples?.length !== 10) throw new Error('The home has not loaded ten samples')
  const quote = (text) => `'${String(text).replace(/'/g, "''")}'`
  for (const { ordinal, listingKey } of samples) {
    console.log(`select public.register_odp_sample_lab(${quote(host)}, ${Number(ordinal)}, ${quote(listingKey)}, ${quote(spaceUri)});`)
  }
} else {
  console.error('Usage: kept-home.mjs partners|settings|sample-sql …')
  process.exit(2)
}
