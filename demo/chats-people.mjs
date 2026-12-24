// Invented people for the kept chat lab (`bash demo/chats-run.sh --keep`), made through the apps' own servers, and the lab's
// mail page. Used by demo/chats-walk.mjs (a browser walks through them) and by `bash demo/chats-run.sh --prepare`
// (three chats ready for a person to try by hand). Everything here is outside the lab's containers: it reaches the apps on
// the loopback ports the kept lab publishes, like demo/kept-check.mjs.
import assert from 'node:assert/strict'
import { createHash, X509Certificate } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import https from 'node:https'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { api, ownerSession, rpc, signUp } from './app-client.mjs'
import { readInstance } from '../deploy/cherry-seed/lib.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** The kept lab of this user: its state directory, certificate, apps, home and mail page (all read, nothing started). */
let labCache
export function keptLab() { return (labCache ??= buildLab()) }
function buildLab() {
  const state = process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state')
  const record = fs.readFileSync(path.join(state, 'odp-demo', 'run')).toString('utf8').split('\0')
  const [, project, work] = record
  assert(project && work, 'There is no kept chat lab. Start it with: bash demo/chats-run.sh --keep')
  const stateDir = path.join(work, 'state')
  const apps = fs.readdirSync(path.join(stateDir, 'cherry-seed')).sort().map(slug => {
    const env = readInstance(path.join(stateDir, 'cherry-seed', slug))
    const homes = JSON.parse(env.CS_HOMES).homes[0]
    return {
      // the page's own https name (what a browser opens); a script on this machine reaches the gateway on its loopback port
      id: env.CS_APP_ID, slug, name: env.CS_NAME, env, pageBase: env.CS_APP_URL, apiBase: `http://127.0.0.1:${env.CS_API_PORT}`,
      anonKey: env.ANON_KEY, serviceKey: env.SERVICE_ROLE_KEY, webhookToken: env.CS_WEBHOOK_TOKEN, copiesKey: env.CS_CHAT_COPIES_KEY, home: homes,
    }
  })
  assert.equal(apps.length, 2, 'The kept chat lab has two apps')
  const [first, second] = apps
  const mailPort = execFileSync('docker', ['port', `${project}-home-mail-1`, '8025/tcp'], { encoding: 'utf8' }).trim().split('\n')[0].split(':').pop()
  // the one https edge: where it listens, and the hash of the lab certificate's key (a browser is told to trust that key only)
  const [edgeBind, edgePort] = execFileSync('docker', ['port', `${project}-home-edge-1`, '443/tcp'], { encoding: 'utf8' }).trim().split('\n')[0].split(/:(?=\d+$)/)
  const cert = new X509Certificate(fs.readFileSync(path.join(work, 'tls', 'cert.pem')))
  const spki = createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64')
  const homeHost = new URL(first.home.pdsUrl).host
  return { project, work, stateDir, ca: path.join(work, 'tls', 'ca.pem'), first, second, apps, mailPort, mailPage: `http://127.0.0.1:${mailPort}`, mailName: 'https://mail.odp.test', homeUrl: first.home.pdsUrl, homeHost,
    edgeBind, edgePort, spki, sheetDir: path.join(work, 'sheet'),
    /** The flags that let a Chromium reach every name of the lab through the edge and trust only the lab certificate's key. */
    browserFlags: [`--host-resolver-rules=MAP *.odp.test ${edgeBind}:${edgePort}, MAP *.odp.lab ${edgeBind}:${edgePort}, MAP plc.directory ${edgeBind}:${edgePort}`, `--ignore-certificate-errors-spki-list=${spki}`],
    /** A request to the home by its https name through the edge (this machine cannot resolve the lab's names). */
    homeAsk: (route, headers = {}) => new Promise((resolve, reject) => https.request({ host: edgeBind, port: Number(edgePort), servername: homeHost, path: route, headers: { host: homeHost, ...headers }, ca: fs.readFileSync(path.join(work, 'tls', 'ca.pem')), timeout: 20_000 }, answer => {
      let body = ''
      answer.on('data', chunk => { body += chunk })
      answer.on('end', () => resolve({ status: answer.statusCode, ok: answer.statusCode < 300, body }))
    }).on('error', reject).end()) }
}

/** Mail the homes and the apps sent, newest first, read from the lab's mail page: [{ time, to, code }]. */
export async function readMail(lab) {
  const page = await (await fetch(lab.mailPage, { signal: AbortSignal.timeout(10_000) })).text()
  return [...page.matchAll(/<tr><td>([^<]*)<\/td><td>([^<]*)<\/td><td>([^<]*)<\/td><\/tr>/g)].map(([, time, to, code]) => ({ time, to, code }))
}
/** The newest emailed code for an address that arrived after `since` (ms); waits for it like a person waits for the mail. */
export async function mailedCode(lab, email, { since = 0, timeout = 60_000, kind = 'home' } = {}) {
  const deadline = Date.now() + timeout
  const wanted = email.toLowerCase()
  const pattern = kind === 'home' ? /^[A-Z0-9]{5}-[A-Z0-9]{5}$/ : /^\d{6}$/
  for (;;) {
    const hit = (await readMail(lab)).find(mail => Date.parse(mail.time) >= since && mail.to.toLowerCase().includes(wanted) && pattern.test(mail.code))
    if (hit) return hit.code
    assert(Date.now() < deadline, `No ${kind === 'home' ? 'home' : 'app'} code was mailed to ${email} within ${timeout / 1000} seconds`)
    await sleep(1000)
  }
}

/** A person is { label, name, email, password, headline, openTo } and is signed up, with a profile, in `app`. */
export async function joinApp(app, person) {
  person.app = app
  person.token = await signUp(app, person)
  const account = await rpc(app, 'my_account', person.token)
  person.householdId = account.household_id
  const session = await ownerSession(app, person.token)
  Object.assign(person, { did: session.did, spaceUri: session.spaceUri })
  const assistantKey = await rpc(app, 'rotate_assistant_key', person.token)
  const bound = await api(app, '/functions/v1/odp-managed', { body: { operation: 'assistant-create-profile', key: assistantKey, args: { listing: { headline: person.headline } } } })
  assert(bound.ok, `${person.label}'s profile could not be saved to the home (${JSON.stringify(bound).slice(0, 200)})`)
  const listings = await api(app, `/rest/v1/listings?select=id&household_id=eq.${person.householdId}`, { key: app.serviceKey })
  person.listingId = listings[0]?.id
  assert(person.listingId, `${person.label} has no profile in ${app.name}`)
  return person
}
/** One likes, the other says yes, they write; returns the chat's id in the app. */
export async function chatInApp(app, from, to, lines) {
  const like = await rpc(app, 'send_like', from.token, { p_listing_id: to.listingId, p_reason: lines[0] })
  await rpc(app, 'answer_like', to.token, { p_like_id: like.id, p_answer: 'yes' })
  const [conversation] = await rpc(app, 'list_conversations', to.token)
  assert(conversation?.id, 'No chat opened after the like was answered')
  const writers = [to, from]
  for (const [index, text] of lines.slice(1).entries()) await rpc(app, 'send_message', writers[index % 2].token, { p_conversation_id: conversation.id, p_text: text })
  return conversation.id
}
export const blockInApp = (app, blocker, other) => rpc(app, 'block_household', blocker.token, { p_household_id: other.householdId })

/** The app's writer copies the chats into the people's own accounts (the database does it once a minute; here it is asked at once). */
export async function copyChats(app, until, seconds = 120) {
  const call = async () => {
    const response = await fetch(`${app.apiBase}/functions/v1/odp-managed`, { method: 'POST', signal: AbortSignal.timeout(30_000),
      headers: { 'content-type': 'application/json', apikey: app.anonKey, authorization: `Bearer ${app.copiesKey}` }, body: JSON.stringify({ operation: 'copy-chats' }) })
    assert.equal(response.status, 202, `The chat copy writer of ${app.name} answered HTTP ${response.status}`)
  }
  await call()
  const deadline = Date.now() + seconds * 1000
  for (let round = 0; until; round += 1) {
    if ((await until()) === true) return
    assert(Date.now() < deadline, `The chat copies did not reach the homes within ${seconds} seconds`)
    await sleep(2000)
    if (round % 3 === 2) await call()
  }
}
/** What a person's own account at the home holds as chats (read with the app's own open session of the account). */
export async function ownChats(app, person, lab = keptLab()) {
  const session = await ownerSession(app, person.token)
  const space = `at:space/${person.did}/com.opendatingprotocol.chatSpace/chats`
  const list = async collection => {
    const response = await lab.homeAsk(`/xrpc/com.atproto.space.listRecords?${new URLSearchParams({ space, repo: person.did, collection })}`, { authorization: `Bearer ${session.accessJwt}` })
    if (!response.ok) return []
    return (JSON.parse(response.body).records ?? []).map(record => record.value)
  }
  return { chats: await list('com.opendatingprotocol.chat'), messages: await list('com.opendatingprotocol.chatMessage') }
}
/** Waits until both people's accounts hold the chat with `lines` messages (and, for a block, the blocker's chat is marked). */
export async function waitForCopies(app, people, lines, { blocker } = {}) {
  await copyChats(app, async () => {
    for (const who of people) {
      const held = await ownChats(app, who)
      if (held.messages.length < lines) return false
      if (blocker === who && !held.chats.some(chat => chat.blocked === true)) return false
    }
    return true
  })
}

export function person(label, name, tag, headline, openTo = ['dating']) {
  return { label, name, email: `${name.toLowerCase()}.${tag}@example.test`, password: `Cherry-${name}-${tag}-1`, headline, openTo }
}
