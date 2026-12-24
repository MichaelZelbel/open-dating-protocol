#!/usr/bin/env node
// Proves the chat lab's https edge from outside, as a browser with a host mapping reaches it (run by `demo/chats-run.sh --keep`):
//   node demo/chats-edge-check.mjs <state dir> <edge address> <edge port>      (NODE_EXTRA_CA_CERTS = the lab certificate authority)
// Every name answers, the home's documents carry the names the apps use, and each app serves a client document that names itself.
import assert from 'node:assert/strict'
import https from 'node:https'
import fs from 'node:fs'
import path from 'node:path'
import { readInstance } from '../deploy/cherry-seed/lib.mjs'

const [stateDir, bind, port] = process.argv.slice(2)
const ask = (name, route, headers = {}) => new Promise((resolve, reject) => {
  https.request({ host: bind, port: Number(port), servername: name, path: route, headers: { host: name, ...headers }, timeout: 20_000 }, answer => {
    let body = ''
    answer.on('data', chunk => { body += chunk })
    answer.on('end', () => resolve({ status: answer.statusCode, body }))
  }).on('error', reject).on('timeout', function () { this.destroy(new Error(`${name}${route} did not answer`)) }).end()
})
async function eventually(label, run) {
  let last
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { last = await run(); if (last === true) return } catch (error) { last = error.message }
    await new Promise(resolve => setTimeout(resolve, 2000))
  }
  assert.fail(`${label}: ${last}`)
}
const apps = fs.readdirSync(path.join(stateDir, 'cherry-seed')).sort().map(slug => readInstance(path.join(stateDir, 'cherry-seed', slug)))
// the gateway answers for a function once it has found it; the instances were only just started
for (const app of apps) for (const name of ['odp-bind', 'odp-managed']) {
  await eventually(`${app.CS_NAME} function ${name}`, async () => {
    const response = await fetch(`http://127.0.0.1:${app.CS_API_PORT}/functions/v1/${name}`, { headers: { apikey: app.ANON_KEY } }).catch(() => null)
    return (response?.status ?? 0) > 0 && response.status < 500 || `HTTP ${response?.status}`
  })
}
for (const app of apps) {
  const origin = `https://${app.CS_APP_ID}.odp.lab`
  await eventually(`${app.CS_NAME} client document`, async () => {
    const answer = await ask(`${app.CS_APP_ID}.odp.lab`, '/odp-client-metadata.json')
    return answer.status === 200 && JSON.parse(answer.body).client_id === `${origin}/odp-client-metadata.json` || `HTTP ${answer.status} ${answer.body.slice(0, 120)}`
  })
  await eventually(`${app.CS_NAME} login service`, async () => {
    const answer = await ask(`api.${app.CS_APP_ID}.odp.test`, '/auth/v1/settings', { apikey: app.ANON_KEY })
    return answer.status === 200 || `HTTP ${answer.status} ${answer.body.slice(0, 120)}`
  })
}
await eventually('the home', async () => {
  const answer = await ask('pds.kept.odp.test', '/.well-known/oauth-authorization-server')
  return answer.status === 200 && JSON.parse(answer.body).issuer === 'https://pds.kept.odp.test' || `HTTP ${answer.status} ${answer.body.slice(0, 160)}`
})
await eventually('the home accounts service', async () => {
  const answer = await ask('accounts.kept.odp.test', `/v1/apps/${apps[0].CS_APP_ID}/client-metadata.json`)
  return answer.status === 200 || `HTTP ${answer.status}`
})
for (const name of ['mail.odp.test', 'start.odp.test']) await eventually(name, async () => (await ask(name, '/')).status === 200)
console.log(`The edge answers for every name of the chat lab on ${bind}:${port}.`)
