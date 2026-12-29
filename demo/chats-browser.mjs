// What a person does in a browser in the kept chat lab, by clicking and typing only: sign in to an app with its emailed code,
// bring the account to a second app through the home's own page, open and write in chats, leave an app. Used by the walk
// (demo/chats-walk.mjs) and by the starter that prepares the owner's browsers (demo/try-prepare.mjs).
// `who` is { name, email, page }. `walks` is the second app ({ pageBase, slug, name }); `codeFor(email, { since, kind })` returns the
// newest code mailed to an address ('app' = six digits, 'home' = XXXXX-XXXXX); `shot(who, what)` takes a picture (or does nothing);
// `track(who)` tells the caller whose page was used last.
/** Closes the cookie note: a site that counts no visits only says so ("OK"), Cherishly's own asks. */
export async function acceptCookies(page) { await page.getByRole('button', { name: /^(OK|Just the essentials)$/ }).click({ timeout: 3000 }).catch(() => {}) }

export function makeActions({ walks, codeFor, shot = async () => {}, track = () => {} }) {
  /** Sign in to an app with the code it emails (the code is read on the mail page). A new person is asked who they are first. */
  async function signInByCode(who, app, next = '/chats', { viaLink = false } = {}) {
    track(who)
    const page = who.page
    await page.goto(`${app.pageBase}/`)
    await acceptCookies(page)
    await page.goto(viaLink ? `${app.pageBase}/signin` : `${app.pageBase}/signin?next=${next}`)
    if (viaLink) await page.getByText('I already have a dating profile from another app').first().click()
    const since = Date.now() - 2000
    await page.getByLabel('Email').fill(who.email)
    await page.getByRole('button', { name: 'Email me a code' }).click()
    await page.getByLabel('Code').waitFor()
    await shot(who, `${app.slug}-signin-code`)
    await page.getByLabel('Code').fill(await codeFor(who.email, { since, kind: 'app' }))
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.waitForURL(url => !url.pathname.startsWith('/signin'), { timeout: 20_000 })
    await page.waitForLoadState('networkidle').catch(() => {})
    await page.waitForTimeout(1500)
    if (/\/welcome/.test(page.url())) {
      await page.getByLabel('First name').fill(who.name)
      await page.getByLabel('Day').fill('14'); await page.getByLabel('Month').fill('3'); await page.getByLabel('Year').fill('1990')
      await page.getByRole('checkbox').check()
      await shot(who, `${app.slug}-welcome`)
      await page.getByRole('button', { name: 'Continue' }).click()
      await page.waitForURL(url => !url.pathname.startsWith('/welcome'), { timeout: 20_000 })
    }
  }
  /** A person who has just connected is hidden and sees nobody until the app has read their chats (an account the app made is read by the
   *  server's job, once a minute). Waits on Browse, without ever opening Chats, until that is done: the sentence "We first look at who you
   *  blocked in other dating apps" is gone and profiles are listed. */
  async function waitForReading(who, { seconds = 240 } = {}) {
    track(who)
    const page = who.page
    await page.goto(`${walks.pageBase}/browse`)
    const deadline = Date.now() + seconds * 1000
    for (;;) {
      const reading = await page.getByText('We first look at who you blocked in other dating apps').count()
      if (!reading && await page.getByText('View profile').count()) return
      if (Date.now() > deadline) throw new Error(`${who.name}'s profile is still hidden after ${seconds} seconds`)
      await page.waitForTimeout(3000)
    }
  }
  /** What the person's Browse says right after connecting: the one sentence, or (when the reading is done already) profiles. */
  async function browseNow(who) {
    track(who)
    await who.page.goto(`${walks.pageBase}/browse`)
    await who.page.waitForTimeout(2500)
    return { reading: (await who.page.getByText('We first look at who you blocked in other dating apps').count()) > 0, profiles: await who.page.getByText('View profile').count() }
  }
  /** A person who has just come opens "Chats" and waits until their earlier chat is listed: that is when the page has brought it in. */
  async function waitForChatsToCome(who) {
    track(who)
    await who.page.goto(`${walks.pageBase}/chats`)
    await who.page.locator('.pl-chatrow').first().waitFor({ timeout: 150_000 })
  }
  /** Opens the chat with this name once it is listed as one that can be written to. A page brings in a person's earlier chats when
   *  "Chats" opens and looks again every few seconds, so the chat opens some seconds after the second person has come. */
  async function openChat(who, app, otherName, { waitSeconds = 150 } = {}) {
    track(who)
    const page = who.page
    const open = page.locator('.pl-chatlist:not(.pl-earlier .pl-chatlist) .pl-chatrow', { hasText: otherName }).first()
    const deadline = Date.now() + waitSeconds * 1000
    for (;;) {
      await page.goto(`${app.pageBase}/chats`)
      if (await open.waitFor({ timeout: 25_000 }).then(() => true, () => false)) break
      if (Date.now() > deadline) throw new Error(`${who.name} does not get a chat with ${otherName} that can be written to within ${waitSeconds} seconds`)
    }
    await open.click()
    await page.locator('#msg').waitFor()
  }
  async function writeLine(who, text) {
    await who.page.locator('#msg').fill(text)
    await who.page.getByRole('button', { name: 'Send' }).click()
    await who.page.getByText(text).first().waitFor({ timeout: 15_000 })
  }
  /** City Walks, for a person who has an account in another app: its emailed code, "Use the dating account you already have",
   *  then the home's own page: "Forgot?", the code the home emails, a password, "Authorize", and back with "Use this profile". */
  async function signInToSecondApp(who) {
    const page = who.page
    await signInByCode(who, walks, '/open-dating', { viaLink: true })
    await page.waitForURL(/\/open-dating/, { timeout: 20_000 })
    await page.getByRole('button', { name: /Local home/ }).first().waitFor({ timeout: 30_000 })
    await shot(who, 'city-walks-choose-home')
    await page.getByRole('button', { name: /Local home/ }).first().click()
    await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor({ timeout: 30_000 })
    await shot(who, 'home-welcome')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByText('Forgot?', { exact: true }).click()
    const homeSince = Date.now() - 2000
    await page.getByLabel('Username or Email').fill(who.email)
    await shot(who, 'home-forgot')
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByLabel('Reset code').waitFor()
    who.ownPassword = 'Probe-1234'
    await page.getByLabel('Reset code').fill(await codeFor(who.email, { since: homeSince }))
    await page.getByLabel('New password').fill(who.ownPassword)
    await shot(who, 'home-new-password')
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByRole('button', { name: 'Okay' }).click()
    await page.getByLabel('Username or Email').fill(who.email)
    await page.getByRole('textbox', { name: 'Password' }).fill(who.ownPassword)
    // "Remember this account on this device": the home then keeps this sign-in for months, not two weeks
    await page.getByRole('checkbox', { name: /Remember this account/ }).check({ timeout: 3000 }).catch(() => {})
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByRole('button', { name: 'Authorize' }).waitFor({ timeout: 20_000 })
    await shot(who, 'home-authorize')
    await page.getByRole('button', { name: 'Authorize' }).click()
    await page.getByRole('button', { name: /^Use this profile/ }).waitFor({ timeout: 30_000 })
    await shot(who, 'city-walks-your-profile')
    await page.getByRole('button', { name: /^Use this profile/ }).click()
    await page.waitForURL(url => !url.pathname.startsWith('/open-dating'), { timeout: 30_000 })
    await shot(who, 'city-walks-after-profile')
  }
  /** Leaves Cherry Seed in the account settings. */
  async function leaveApp(who, app) {
    track(who)
    const page = who.page
    await page.goto(`${app.pageBase}/account`)
    await page.getByRole('button', { name: `Leave ${app.name}` }).click()
    await shot(who, 'leave-asks')
    await page.getByRole('button', { name: `Yes, leave ${app.name}` }).click()
    await page.waitForTimeout(4000)
    await shot(who, 'leave-done')
  }

  return { signInByCode, waitForReading, browseNow, waitForChatsToCome, openChat, writeLine, signInToSecondApp, leaveApp }
}
