#!/usr/bin/env node
// Runs on the OWNER'S PC (Windows), against the kept chat lab on the server (bash demo/chats-run.sh --keep). It makes the people of the
// lab's sheet ready, so that he only has to look and write: it signs each of them in with a HEADLESS Chrome of their own (no window
// opens), one browser folder per person under .try\profiles\<Name> (git-ignored), with the same host mapping and certificate-key flags
// as demo/try-open.ps1 uses later. Then it opens every folder again and checks each person's page by its text.
//
//   node demo/try-prepare.mjs                 make the people on the server (bash demo/chats-run.sh --prepare over ssh), sign them in, check
//   node demo/try-prepare.mjs --check         only check the folders that are there (after a night, or after the containers restarted)
//   --write-test      also: Lena and Pim write a line each in their open chat (shows that the kept sign-ins still work)
//   options: --server <ssh name of the lab's machine>, or ODP_TRY_SERVER  --pictures <folder> (a picture of every person's page)  --chrome <chrome.exe>
//
// The lab writes ~/.odp-try/lab.json at every start (its edge address and the hash of its certificate's key); this reads it over ssh.
// Needs node, ssh to the server, Chrome, and playwright-core or playwright (found in the global npm folder, or ODP_TRY_PLAYWRIGHT = its folder).
import { execFileSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import { createRequire } from 'node:module'
import path from 'node:path'
import { makeActions } from './chats-browser.mjs'

const args = process.argv.slice(2)
const flag = name => { const i = args.indexOf(`--${name}`); return i === -1 ? undefined : (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true) }
const SERVER = flag('server') || process.env.ODP_TRY_SERVER
if (!SERVER) throw new Error("Say which machine runs the lab: --server <ssh name>, or set ODP_TRY_SERVER")
const CHECK_ONLY = flag('check') === true
const PICTURES = flag('pictures') && flag('pictures') !== true ? path.resolve(flag('pictures')) : null
const ROOT = path.resolve(import.meta.dirname, '..')
const TRY = path.join(ROOT, '.try')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function chromePath() {
  const wanted = flag('chrome')
  const candidates = [typeof wanted === 'string' ? wanted : '', 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe')].filter(Boolean)
  const found = candidates.find(file => fs.existsSync(file))
  if (!found) throw new Error('Chrome was not found (use --chrome <chrome.exe>)')
  return found
}
function playwright() {
  const globalRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8', shell: true }).trim()
  const roots = [process.env.ODP_TRY_PLAYWRIGHT, path.join(globalRoot, 'playwright-core'), path.join(globalRoot, 'playwright')].filter(Boolean)
  for (const root of roots) { try { return createRequire(path.join(root, 'x.js'))(root) } catch { /* try the next */ } }
  throw new Error('playwright-core was not found (set ODP_TRY_PLAYWRIGHT to its folder)')
}
const ssh = command => execFileSync('ssh', ['-o', 'BatchMode=yes', SERVER, command], { encoding: 'utf8', maxBuffer: 20_000_000 })

// ---- the lab, as the lab itself describes it -------------------------------------------------------------------------------
const lab = JSON.parse(ssh('cat ~/.odp-try/lab.json'))
const walks = { slug: lab.apps.second.slug, name: lab.apps.second.name, pageBase: `https://${lab.apps.second.slug}.odp.lab` }
const cherry = { slug: lab.apps.first.slug, name: lab.apps.first.name, pageBase: `https://${lab.apps.first.slug}.odp.lab` }
const flags = [`--host-resolver-rules=MAP *.odp.test ${lab.edge}, MAP *.odp.lab ${lab.edge}, MAP plc.directory ${lab.edge}`, `--ignore-certificate-errors-spki-list=${lab.spki}`]

/** A page of the lab by its https name, through the edge, trusting only the certificate key the lab file names. Gives { body, serverTime }. */
function edgeGet(host, route) {
  return new Promise((resolve, reject) => https.request({
    host: lab.bind, port: lab.port, servername: host, path: route, headers: { host }, timeout: 15_000, rejectUnauthorized: false,
    checkServerIdentity: (_name, certificate) => {
      const spki = createHash('sha256').update(new X509Certificate(certificate.raw).publicKey.export({ type: 'spki', format: 'der' })).digest('base64')
      return spki === lab.spki ? undefined : new Error('The lab certificate has another key than the lab file says')
    },
  }, answer => {
    let body = ''
    answer.on('data', chunk => { body += chunk })
    answer.on('end', () => resolve({ body, serverTime: Date.parse(answer.headers.date) }))
  }).on('error', reject).end())
}
let skew = 0   // the server's clock minus this PC's clock: the mail page tells the server's time
async function mailRows() {
  const { body, serverTime } = await edgeGet('mail.odp.test', '/')
  if (Number.isFinite(serverTime)) skew = serverTime - Date.now()
  return [...body.matchAll(/<tr><td>([^<]*)<\/td><td>([^<]*)<\/td><td>([^<]*)<\/td><\/tr>/g)].map(([, time, to, code]) => ({ time: Date.parse(time), to, code }))
}
async function codeFor(email, { since = 0, timeout = 90_000, kind = 'home' } = {}) {
  const pattern = kind === 'home' ? /^[A-Z0-9]{5}-[A-Z0-9]{5}$/ : /^\d{6}$/
  const deadline = Date.now() + timeout
  for (;;) {
    const rows = await mailRows()
    const hit = rows.find(mail => mail.time >= since + skew - 1000 && mail.to.toLowerCase().includes(email.toLowerCase()) && pattern.test(mail.code))
    if (hit) return hit.code
    if (Date.now() > deadline) throw new Error(`No ${kind} code was mailed to ${email} within ${timeout / 1000} seconds`)
    await sleep(1000)
  }
}

// ---- browsers ---------------------------------------------------------------------------------------------------------------
const { chromium } = playwright()
const executablePath = chromePath()
const profileDir = name => path.join(TRY, 'profiles', name)
async function open(name) {
  const context = await chromium.launchPersistentContext(profileDir(name), { executablePath, headless: true, viewport: { width: 1000, height: 900 }, args: flags })
  const page = context.pages()[0] ?? await context.newPage()
  return { name, context, page, reports: [] }
}
const close = who => who.context.close().catch(() => {})
const act = makeActions({ walks, codeFor })

// ---- who is who -------------------------------------------------------------------------------------------------------------
function people() {
  const sheet = JSON.parse(ssh(`cat ${lab.sheetDir}/people.json`))
  const by = key => sheet.pairs.find(pair => pair.key === key).people
  const [lena, pim] = by('A'), [rosa, sven] = by('B'), [tara, uwe] = by('C'), [nora, olle] = by('D')
  return { password: sheet.password, lena, pim, rosa, sven, tara, uwe, nora, olle }
}

// ---- making them ready ------------------------------------------------------------------------------------------------------
async function prepare(p) {
  fs.rmSync(TRY, { recursive: true, force: true })
  fs.mkdirSync(path.join(TRY, 'profiles'), { recursive: true })
  const targets = {}
  const lena = await open('Lena'), pim = await open('Pim'), rosa = await open('Rosa'), tara = await open('Tara'), uwe = await open('Uwe')
  const all = [lena, pim, rosa, tara, uwe]
  Object.assign(lena, p.lena); Object.assign(pim, p.pim); Object.assign(rosa, p.rosa); Object.assign(tara, p.tara); Object.assign(uwe, p.uwe)
  const log = text => console.log(`  ${new Date().toTimeString().slice(0, 8)}  ${text}`)
  try {
    await Promise.all([
      (async () => {   // A: both sign in to the second app; their chat from the first app opens for both
        await Promise.all([act.signInToSecondApp(lena), act.signInToSecondApp(pim)]); log('Lena and Pim are signed in to the second app')
        await Promise.all([act.waitForChatsToCome(lena), act.waitForChatsToCome(pim)])
        await Promise.all([act.openChat(lena, walks, 'Pim'), act.openChat(pim, walks, 'Lena')])
        targets.Lena = { chat: lena.page.url() }; targets.Pim = { chat: pim.page.url() }; log('Lena and Pim have their chat open')
      })(),
      (async () => {   // B: only Rosa comes: her chat can only be read
        await act.signInToSecondApp(rosa); await act.waitForChatsToCome(rosa)
        await rosa.page.locator('.pl-earlier .pl-chatrow').first().click()
        await rosa.page.getByText('Someone from').first().waitFor()
        targets.Rosa = { chat: rosa.page.url() }; log('Rosa is signed in and reads her chat')
      })(),
      (async () => {   // C: both come, Tara blocked Uwe in the first app
        await Promise.all([act.signInToSecondApp(tara), act.signInToSecondApp(uwe)])
        await Promise.all([act.waitForReading(tara), act.waitForReading(uwe)])
        targets.Tara = { browse: `${walks.pageBase}/browse` }; targets.Uwe = { browse: `${walks.pageBase}/browse` }; log('Tara and Uwe are signed in and their profiles are read in and shown')
      })(),
    ])
  } finally { await Promise.all(all.map(close)) }
  targets.Nora = { signin: `${walks.pageBase}/signin` }
  targets.edge = lab.edge; targets.spki = lab.spki; targets.sheet = 'https://start.odp.test'; targets.mail = 'https://mail.odp.test'
  fs.writeFileSync(path.join(TRY, 'targets.json'), JSON.stringify(targets, null, 2))
  return targets
}

// ---- looking at them again, by text -------------------------------------------------------------------------------------------
async function verify(p, targets) {
  const problems = []
  if (PICTURES) fs.mkdirSync(PICTURES, { recursive: true })
  const picture = async (who, what) => { if (PICTURES) await who.page.screenshot({ path: path.join(PICTURES, `${what}.png`) }) }
  const body = who => who.page.locator('body').innerText()
  const need = (ok, text) => { if (!ok) problems.push(text); console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${text}`) }
  const goto = async (who, url) => { await who.page.goto(url); await who.page.waitForLoadState('networkidle').catch(() => {}); await who.page.waitForTimeout(2500) }
  const named = (who, name) => body(who).then(text => text.includes(name))

  for (const [name, other, lines, step] of [['Lena', 'Pim', 'Yes, ten o clock is good for me.', 1], ['Pim', 'Lena', 'Shall we meet at the harbour on Saturday?', 1]]) {
    const who = await open(name)
    try {
      await goto(who, targets[name].chat)
      await who.page.locator('#msg').waitFor({ timeout: 20_000 }).catch(() => {})
      const text = await body(who)
      need(await who.page.locator('#msg').count() === 1, `${name}: the chat can be written to`)
      need(text.includes(lines), `${name}: the chat shows the old lines`)
      need(text.includes(other), `${name}: the chat is with ${other}`)
      need(await named(who, name), `${name}: the page names ${name} as the signed-in person`)
      await picture(who, `step${step}-${name.toLowerCase()}-chat`)
    } finally { await close(who) }
  }
  {
    const who = await open('Rosa')
    try {
      await goto(who, targets.Rosa.chat)
      const text = await body(who)
      need(text.includes('Someone from'), 'Rosa: her chat shows "Someone from ..." and no name')
      need(await who.page.locator('#msg').count() === 0, 'Rosa: her chat has no field to write in')
      need(await named(who, 'Rosa'), 'Rosa: the page names Rosa as the signed-in person')
      await picture(who, 'step2-rosa-chat')
    } finally { await close(who) }
  }
  for (const [name, other] of [['Tara', 'Uwe'], ['Uwe', 'Tara']]) {
    const who = await open(name)
    try {
      await goto(who, targets[name].browse)
      const text = await body(who)
      need(await who.page.getByText('View profile').count() > 0, `${name}: Browse shows profiles`)
      need(!text.includes(other), `${name}: ${other} is not in Browse`)
      need(await named(who, name), `${name}: the page names ${name} as the signed-in person`)
      await picture(who, `step3-${name.toLowerCase()}-browse`)
      await goto(who, `${walks.pageBase}/chats`)
      await who.page.waitForTimeout(3000)
      need(await who.page.locator('.pl-chatlist:not(.pl-earlier .pl-chatlist) .pl-chatrow').count() === 0, `${name}: no chat to write to`)
    } finally { await close(who) }
  }
  {
    fs.mkdirSync(path.join(TRY, 'profiles'), { recursive: true })
    const who = await open('Nora')
    try {
      await goto(who, targets.Nora.signin)
      need(await who.page.getByRole('button', { name: 'Email me a code' }).count() > 0, 'Nora: City Walks asks her to sign in')
      need(!(await body(who)).includes('Nora'), 'Nora: she is not signed in to City Walks')
      await picture(who, 'step4-nora-signin')
    } finally { await close(who) }
  }
  return problems
}

// ---- one more live proof: the two of the open chat write to each other with what the folders kept (adds two lines to their chat) ----
async function writeTest(targets) {
  const lena = await open('Lena'), pim = await open('Pim')
  const stamp = new Date().toISOString().slice(11, 19)
  try {
    await Promise.all([lena, pim].map(async who => { await who.page.goto(targets[who.name].chat); await who.page.locator('#msg').waitFor({ timeout: 30_000 }) }))
    const first = `Test line from Lena at ${stamp}`, second = `Test line from Pim at ${stamp}`
    await act.writeLine(lena, first)
    await pim.page.getByText(first).first().waitFor({ timeout: 60_000 })
    await act.writeLine(pim, second)
    await lena.page.getByText(second).first().waitFor({ timeout: 60_000 })
    console.log('  ok    Lena wrote, Pim saw it; Pim wrote, Lena saw it')
    return true
  } catch (error) { console.log(`  FAIL  the two cannot write to each other: ${String(error.message).split('\n')[0]}`); return false } finally { await close(lena); await close(pim) }
}

// ---- go ---------------------------------------------------------------------------------------------------------------------
console.log(`The lab: ${lab.edge}, started ${lab.startedAt}`)
if (!CHECK_ONLY) {
  console.log('Making the people on the server ...')
  const out = ssh(`cd ${lab.clone} && XDG_STATE_HOME=${lab.stateHome} bash demo/chats-run.sh --prepare`)
  console.log(out.split('\n').filter(line => /^[A-D]\. |^  \w+: /.test(line)).join('\n'))
}
const p = people()
let targets
if (CHECK_ONLY) targets = JSON.parse(fs.readFileSync(path.join(TRY, 'targets.json'), 'utf8'))
else { console.log('Signing them in, with headless browsers ...'); targets = await prepare(p) }
console.log('Looking at every person again, by text:')
const problems = await verify(p, targets)
if (flag('write-test') && !(await writeTest(targets))) problems.push('write test')
console.log(problems.length ? `\n${problems.length} check(s) failed.` : '\nEveryone is ready. Open the windows with: powershell -File demo/try-open.ps1 -Step 1')
process.exit(problems.length ? 1 : 0)
