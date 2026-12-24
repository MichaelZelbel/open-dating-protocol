#!/usr/bin/env node
// A real browser walks the kept chat lab like a person: by clicking and typing only, with the emailed codes read from the lab's
// mail page. Run it on the machine that runs the kept lab (nothing opens on anyone's own computer; the browser is headless):
//   bash demo/chats-run.sh --keep          # first, with ODP_DEMO_KEEP_ANYWAY=1 while cases 5 and 6 are open
//   node demo/chats-walk.mjs [pictures dir]
// Needs playwright-core and a Chromium (ODP_WALK_PLAYWRIGHT = path of playwright-core's index.mjs, if it is not installed next to this
// folder; ODP_WALK_CHROMIUM = the browser's executable, if playwright's own browser is not installed). Every step takes a picture at 390 x 844 and at 1280 x 800
// and lists what the browser's console and network reported. Steps: a) two people chat in Cherry Seed, b) one signs in to City Walks
// with the account they have, c) the chat is there to read, d) the other signs in too and both write, e) a block holds before anybody opened Chats and afterwards,
// f) Cherry Seed is stopped and the chat is still there. A step that cannot run counts as failed, never as skipped.
import fs from 'node:fs'
import path from 'node:path'
import { makeActions } from './chats-browser.mjs'
import { prepare } from './chats-try.mjs'
import { api, browse, rpc } from './app-client.mjs'
import { blockInApp, chatInApp, joinApp, keptLab, mailedCode, person, waitForCopies } from './chats-people.mjs'

const pw = await import(process.env.ODP_WALK_PLAYWRIGHT ?? 'playwright-core')
const chromium = pw.chromium ?? pw.default.chromium
const out = path.resolve(process.argv[2] ?? 'walk-pictures')
fs.mkdirSync(out, { recursive: true })
const lab = keptLab()
const { first: cherry, second: walks } = lab
const tag = `w${Date.now().toString(36)}`
const letters = tag.replace(/\d/g, digit => 'abcdefghij'[digit]).slice(-4)   // earlier walks leave people of the same name in Browse: a blocked one is found by a name of its own
const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } }
const browser = await chromium.launch({ executablePath: process.env.ODP_WALK_CHROMIUM || undefined, args: ['--no-sandbox', ...lab.browserFlags] })

let picture = 0
const notes = []         // what the browser reported, per picture
const results = []
const failedSteps = new Set()

/** One browser of its own for each person, so no two share a cookie. */
async function browserOf(who) {
  const context = await browser.newContext({ viewport: SIZES.desktop })
  const page = await context.newPage()
  who.page = page
  who.reports = []
  who.visited = []
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) who.visited.push(frame.url()) })
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) who.reports.push(`console ${message.type()}: ${message.text().slice(0, 200)}`) })
  page.on('pageerror', error => who.reports.push(`page error: ${error.message.slice(0, 200)}`))
  page.on('response', response => { if (response.status() >= 400) who.reports.push(`HTTP ${response.status()} ${response.url().slice(0, 120)}`) })
  page.on('requestfailed', request => who.reports.push(`request failed: ${request.url().slice(0, 120)} (${request.failure()?.errorText})`))
  return page
}
/** A picture at both sizes, in walking order. */
async function shot(who, what) {
  picture += 1
  const base = `${String(picture).padStart(2, '0')}-${who.name.toLowerCase()}-${what}`
  for (const [size, viewport] of Object.entries(SIZES)) {
    await who.page.setViewportSize(viewport)
    await who.page.waitForTimeout(400)
    await who.page.screenshot({ path: path.join(out, `${base}-${size}.png`), fullPage: true })
  }
  await who.page.setViewportSize(SIZES.desktop)
  const reported = [...new Set(who.reports.splice(0))]
  notes.push({ picture: base, url: who.page.url(), text: (await who.page.locator('main').first().innerText().catch(() => '')).replace(/\n+/g, ' | ').slice(0, 600), reported })
  console.log(`      picture ${base}${reported.length ? `  (${reported.length} report${reported.length > 1 ? 's' : ''} from the browser)` : ''}`)
}
let selected = null      // ODP_WALK_STEPS=g1,h1 runs only those steps (their earlier steps are not needed then)
let current = null       // whose page was open last, for the sentence under a failed step
async function step(id, title, run, needs = []) {
  if (selected && !selected.includes(id)) return
  const missing = selected ? [] : needs.filter(need => failedSteps.has(need))
  if (missing.length) { failedSteps.add(id); results.push({ id, ok: false }); console.log(`  FAIL  ${id}  ${title}\n        not run, because step ${missing[0]} did not pass`); return }
  try { await run(); results.push({ id, ok: true }); console.log(`  ok    ${id}  ${title}`) }
  catch (error) {
    failedSteps.add(id); results.push({ id, ok: false })
    const where = current?.page ? `${current.name}'s page was ${current.page.url()}: ${(await current.page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300)}` : ''
    const heard = current?.reports ? [...new Set(current.reports)].slice(0, 8).map(line => `\n        browser: ${line.slice(0, 220)}`).join('') : ''
    console.log(`  FAIL  ${id}  ${title}\n        ${String(error.message).split('\n')[0]}\n        ${where}${heard}`)
  }
}
selected = process.env.ODP_WALK_STEPS ? process.env.ODP_WALK_STEPS.split(',') : null

/** The sign-in token of a person's page in City Walks (the page keeps it where the app's own login library does). */
async function walksToken(who) {
  return who.page.evaluate(() => { try { return JSON.parse(localStorage.getItem('cherishly-auth'))?.access_token ?? null } catch { return null } })
}
/** Right after both have connected, before anybody opened Chats: neither finds the other in Browse by name, and a like sent through the server is refused. */
async function proveBlockBeforeChats(first, second, label) {
  for (const who of [first, second]) {
    if (who.visited.some(url => /\/chats/.test(url))) throw new Error(`${who.name} had opened Chats before the proof (${label})`)
  }
  for (const [me, other] of [[first, second], [second, first]]) {
    const now = await browseNow(me)
    if (!now.reading && !now.profiles) throw new Error(`${me.name}'s Browse shows neither the sentence about the blocks nor any profile, so nothing was proved (${label})`)
    if (await me.page.getByText(other.name).count()) throw new Error(`${me.name} finds ${other.name} in Browse right after connecting (${label})`)
    await shot(me, `${label}-browse-before-chats`)
    const token = await walksToken(me)
    if (!token) throw new Error(`${me.name}'s sign-in in ${walks.name} was not found in the page`)
    if ((await browse(walks, token, other.headline)).length) throw new Error(`${me.name} finds ${other.name} in ${walks.name} through the server before the chats were read (${label})`)
    const there = await api(walks, `/rest/v1/listings?select=id&headline=eq.${encodeURIComponent(other.headline)}`, { key: walks.serviceKey })
    if (!there.length) throw new Error(`${other.name}'s profile is not in ${walks.name}, so nothing was proved (${label})`)
    let liked = null
    try { await rpc(walks, 'send_like', token, { p_listing_id: there[0].id, p_reason: 'Hello before reading' }); liked = true } catch { liked = false }
    if (liked) throw new Error(`${me.name} could like ${other.name} through the server before the chats were read (${label})`)
  }
}

// ---- what a person does: demo/chats-browser.mjs -------------------------------------------------------------------------
const act = makeActions({ walks, codeFor: (email, options) => mailedCode(lab, email, options), shot: (who, what) => shot(who, what), track: who => { current = who } })
const { signInByCode, waitForReading, browseNow, waitForChatsToCome, openChat, writeLine, signInToSecondApp, leaveApp } = act

// ---- the people ---------------------------------------------------------------------------------------------------------
const mila = person('Mila', 'Mila', tag, 'Mila likes harbour walks')
const joost = person('Joost', 'Joost', tag, 'Joost likes long bike rides')
const nora = person('Nora', 'Nora', tag, 'Nora likes folk dancing')
const olle = person('Olle', 'Olle', tag, 'Olle likes sourdough baking')
const tessa = person('Tessa', `Tessa${letters}`, tag, `Tessa${letters} likes quiet museums`)
const ruben = person('Ruben', `Ruben${letters}`, tag, `Ruben${letters} likes street food`)
console.log(`The walk (pictures in ${out}); a step that cannot run fails:`)
try {
  await step('a1', 'Mila and Joost have an account and a chat in Cherry Seed', async () => {
    for (const who of [mila, joost]) await joinApp(cherry, who)
    await chatInApp(cherry, mila, joost, ['Hello Joost, I liked your bike ride photo', 'Hello Mila, thank you, nice to meet you'])
    await waitForCopies(cherry, [mila, joost], 2)
  })
  await step('a2', 'both sign in to Cherry Seed in a browser and write to each other', async () => {
    await browserOf(mila); await browserOf(joost)
    await signInByCode(mila, cherry); await openChat(mila, cherry, 'Joost'); await shot(mila, 'cherry-seed-chat')
    await signInByCode(joost, cherry); await openChat(joost, cherry, 'Mila')
    await writeLine(mila, 'Shall we meet at the harbour on Saturday?')
    await joost.page.getByText('Shall we meet at the harbour on Saturday?').first().waitFor({ timeout: 20_000 })
    await writeLine(joost, 'Yes, ten o clock is good for me.')
    await shot(joost, 'cherry-seed-chat-answered')
  }, ['a1'])
  await step('b1', 'Mila signs in to City Walks with the account she has (emailed codes, her own password at the home, allow)', async () => { await signInToSecondApp(mila) }, ['a2'])
  await step('c1', 'City Walks shows the chat to Mila, to read only, without a name', async () => {
    await mila.page.goto(`${walks.pageBase}/chats`)
    await mila.page.getByText('Earlier chats, only to read').waitFor({ timeout: 150_000 })
    await shot(mila, 'city-walks-chats-read-only')
    await mila.page.locator('.pl-earlier .pl-chatrow').first().click()
    await mila.page.getByText('Someone from').first().waitFor()
    if (await mila.page.locator('#msg').count()) throw new Error('Mila can write into a chat that is only to be read')
    // the words of the chat itself may use a name; the heading and the list must not say who the other side is
    if (await mila.page.locator('main h1, main h2, main h3, .pl-chatrow').filter({ hasText: 'Joost' }).count()) throw new Error('the read-only chat names Joost in its heading')
    await shot(mila, 'city-walks-read-only-chat')
  }, ['b1'])
  await step('d1', 'Joost signs in to City Walks the same way', async () => { await signInToSecondApp(joost) }, ['c1'])
  await step('d2', 'the chat is open for both; each writes a line and the other sees it', async () => {
    await waitForChatsToCome(joost)
    await openChat(mila, walks, 'Joost'); await openChat(joost, walks, 'Mila')
    await writeLine(mila, 'Hello from City Walks.')
    await joost.page.getByText('Hello from City Walks.').first().waitFor({ timeout: 20_000 })
    await writeLine(joost, 'Got it, and hello back.')
    await mila.page.getByText('Got it, and hello back.').first().waitFor({ timeout: 20_000 })
    await shot(mila, 'city-walks-chat-open'); await shot(joost, 'city-walks-chat-open')
  }, ['d1'])
  await step('e1', 'Tessa blocks Ruben in Cherry Seed, both sign in to City Walks, neither finds the other', async () => {
    for (const who of [tessa, ruben]) await joinApp(cherry, who)
    await chatInApp(cherry, tessa, ruben, ['Hello Ruben, I like street food too', 'Hello Tessa, nice to meet you'])
    await waitForCopies(cherry, [tessa, ruben], 2)
    await blockInApp(cherry, tessa, ruben)
    await waitForCopies(cherry, [tessa, ruben], 2, { blocker: tessa })
    await browserOf(tessa); await browserOf(ruben)
    for (const who of [tessa, ruben]) await signInToSecondApp(who)
    // the proof comes first: nobody has opened Chats, the app has not read anything yet (or only just now)
    await proveBlockBeforeChats(tessa, ruben, 'tessa-ruben')
    // then the reading ends by itself (the server's job), Browse shows profiles again, still without the other
    for (const who of [tessa, ruben]) await waitForReading(who)
    for (const [me, other] of [[tessa, ruben], [ruben, tessa]]) {
      await me.page.goto(`${walks.pageBase}/browse`); await me.page.waitForTimeout(3000)
      if (!(await me.page.getByText('View profile').count())) throw new Error(`${me.name}'s Browse shows no profile at all, so nothing was proved`)
      if (await me.page.getByText(other.name).count()) throw new Error(`${me.name} finds ${other.name} in Browse`)
      await shot(me, 'city-walks-browse-blocked')
      await me.page.goto(`${walks.pageBase}/chats`)
      await me.page.getByText('Looking for your chats from other dating apps').or(me.page.getByText('No chats yet.')).first().waitFor({ timeout: 30_000 }).catch(() => {})
      await shot(me, 'city-walks-chats-looking')
      await me.page.waitForFunction(() => !/Looking for (your|more) chats from other dating apps/.test(document.body.innerText), null, { timeout: 150_000 })
      await me.page.waitForTimeout(4000)
      if (await me.page.locator('.pl-chatlist:not(.pl-earlier .pl-chatlist) .pl-chatrow').count()) throw new Error(`${me.name} has a chat that can be written to`)
      await shot(me, 'city-walks-chats-blocked')
    }
  }, ['a2'])
  await step('g1', 'Nora leaves Cherry Seed (account settings) and gets into City Walks with the emailed codes, her chat with Olle still there to read', async () => {
    for (const who of [nora, olle]) await joinApp(cherry, who)
    await chatInApp(cherry, nora, olle, ['Hello Olle, I saw you bake sourdough', 'Hello Nora, yes, every Sunday'])
    await waitForCopies(cherry, [nora, olle], 2)
    await browserOf(nora)
    await signInByCode(nora, cherry, '/account')
    await leaveApp(nora, cherry)
    await signInToSecondApp(nora)
    await nora.page.goto(`${walks.pageBase}/chats`)
    await nora.page.getByText('Earlier chats, only to read').waitFor({ timeout: 150_000 })
    await shot(nora, 'city-walks-chats-after-leaving')
  })
  // h: the owner's three prepared chats, walked as the sheet at https://start.odp.test says (demo/chats-try.mjs makes them and the sheet)
  let prepared
  await step('h0', 'the three chats and the sheet for the owner are made', async () => { prepared = await prepare(lab, { uniqueNames: true }) })
  await step('h1', 'sheet chat A: Lena finds the chat to read, Pim joins, the chat is open for both and each writes a line', async () => {
    const [lena, pim] = prepared.pairs[0].people
    await browserOf(lena); await browserOf(pim)
    await signInToSecondApp(lena)
    await lena.page.goto(`${walks.pageBase}/chats`)
    await lena.page.getByText('Earlier chats, only to read').waitFor({ timeout: 150_000 })
    await shot(lena, 'sheet-a-lena-chats')
    await signInToSecondApp(pim)
    await waitForChatsToCome(pim)
    await openChat(lena, walks, 'Pim'); await openChat(pim, walks, 'Lena')
    await writeLine(pim, 'Sheet check: hello from City Walks.')
    await lena.page.getByText('Sheet check: hello from City Walks.').first().waitFor({ timeout: 20_000 })
    await writeLine(lena, 'Sheet check: got it.')
    await shot(lena, 'sheet-a-lena-chat-open'); await shot(pim, 'sheet-a-pim-chat-open')
  }, ['h0'])
  await step('h2', 'sheet chat B: only Rosa comes, the chat stays to read, without a name', async () => {
    const rosa = prepared.pairs[1].people[0]
    await browserOf(rosa)
    await signInToSecondApp(rosa)
    await rosa.page.goto(`${walks.pageBase}/chats`)
    await rosa.page.getByText('Earlier chats, only to read').waitFor({ timeout: 150_000 })
    await rosa.page.locator('.pl-earlier .pl-chatrow').first().click()
    await rosa.page.getByText('Someone from').first().waitFor()
    if (await rosa.page.locator('#msg').count()) throw new Error('Rosa can write into a chat that is only to be read')
    await shot(rosa, 'sheet-b-rosa-read-only')
  }, ['h0'])
  await step('h3', 'sheet chat C: Tara and Uwe come, neither finds the other in Browse or among the chats that can be written to', async () => {
    const [tara, uwe] = prepared.pairs[2].people
    await browserOf(tara); await browserOf(uwe)
    for (const who of [tara, uwe]) await signInToSecondApp(who)
    await proveBlockBeforeChats(tara, uwe, 'tara-uwe')
    for (const who of [tara, uwe]) await waitForReading(who)
    for (const [me, other] of [[tara, uwe], [uwe, tara]]) {
      await me.page.goto(`${walks.pageBase}/browse`); await me.page.waitForTimeout(3000)
      if (!(await me.page.getByText('View profile').count())) throw new Error(`${me.name}'s Browse shows no profile at all, so nothing was proved`)
      if (await me.page.getByText(other.name).count()) throw new Error(`${me.name} finds ${other.name} in Browse`)
      await shot(me, 'sheet-c-browse')
      await me.page.goto(`${walks.pageBase}/chats`)
      await me.page.waitForFunction(() => !/Looking for (your|more) chats from other dating apps/.test(document.body.innerText), null, { timeout: 150_000 })
      await me.page.waitForTimeout(4000)
      if (await me.page.locator('.pl-chatlist:not(.pl-earlier .pl-chatlist) .pl-chatrow').count()) throw new Error(`${me.name} has a chat that can be written to`)
      await shot(me, 'sheet-c-chats')
    }
  }, ['h0'])
  await step('f1', 'Cherry Seed is stopped and the chat is still readable in City Walks', async () => {
    const { execFileSync } = await import('node:child_process')
    execFileSync('docker', ['stop', ...['app', 'functions', 'kong'].map(service => `${lab.project}-${cherry.slug}-${service}-1`)], { stdio: 'ignore' })
    try {
      await mila.page.goto(`${walks.pageBase}/chats`)
      await mila.page.getByText('Joost').first().waitFor({ timeout: 30_000 })
      await shot(mila, 'city-walks-chats-first-app-stopped')
    } finally { execFileSync('docker', ['start', ...['kong', 'functions', 'app'].map(service => `${lab.project}-${cherry.slug}-${service}-1`)], { stdio: 'ignore' }) }
  }, ['d2'])
} finally {
  fs.writeFileSync(path.join(out, 'walk-notes.json'), JSON.stringify({ results, notes }, null, 2))
  await browser.close()
}
const failed = results.filter(result => !result.ok)
console.log(`\n${results.length - failed.length} of ${results.length} steps passed.`)
process.exit(failed.length ? 1 : 0)
