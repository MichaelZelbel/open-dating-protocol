// What the app's own page sends to its server, for the check and the demos, which have no page: signing up,
// opening the account the app keeps for a member, and each call to that account. app-page.test.mjs compares
// this file with the app's code (apps/cherry-seed/src/lib) and fails when the two differ.

/** The date of birth of somebody who turned `age` half a year ago, so the age holds on every day of the year. */
export function birthDateFor(age, today = new Date()) {
  return new Date(Date.UTC(today.getUTCFullYear() - age, today.getUTCMonth() - 6, 1)).toISOString().slice(0, 10)
}

export const signUpData = ({ name, age = 30 }) =>
  ({ name, birth_date: birthDateFor(age), consent: true, terms: '2026-12-24' })

/** Opens the member's account. The answer holds no key to it, only a handle that means something to this app's server alone. */
export const OPEN_ACCOUNT = { operation: 'owner-session', handle: true }

/** One call to the member's account: the app's server makes it, if it is one the app itself makes, and answers as the home does. */
export const accountCallHeaders = (session, method, query) => ({
  'x-account-handle': session.handle,
  'x-account-call': query ? `${method}?${new URLSearchParams(query)}` : method,
})
