// Drives one running Cherry Seed instance the way its page does: through its gateway, with plain requests.
// An app here is { id, apiBase, anonKey, serviceKey, webhookToken }.
import assert from 'node:assert/strict'

export async function api(app, route, { token, method, body, headers, key = app.anonKey } = {}) {
  const response = await fetch(`${app.apiBase}${route}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: {
      apikey: key,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      authorization: `Bearer ${token ?? key}`,
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  })
  const text = await response.text()
  const data = text ? JSON.parse(text) : undefined
  assert(response.ok, `${app.id} ${route.split('?')[0]}: HTTP ${response.status} ${data?.message ?? data?.msg ?? data?.error ?? ''}`)
  return data
}

export const rpc = (app, name, token, args = {}) => api(app, `/rest/v1/rpc/${name}`, { token, body: args })

/** Signs a fictional adult up with the app, signs in, and makes the profile the wizard makes. */
export async function signUp(app, person) {
  await api(app, '/auth/v1/signup', { body: {
    email: person.email, password: person.password,
    data: { name: person.name, age: 30, adult: true, consent: true },
  } })
  const session = await api(app, '/auth/v1/token?grant_type=password', { body: { email: person.email, password: person.password } })
  await rpc(app, 'finish_wizard', session.access_token, {
    p_household: { kind: 'single', me: { genders: ['Woman'] }, partners: [] },
    p_listing: { meet: ['Woman', 'Man'], open_to: person.openTo, where: ['vrchat'], headline: person.headline },
  })
  return session.access_token
}

/**
 * What the member's own app does at sign-in: opens the member's account and Space on the app's home
 * (`owner-session`). Once the profile is shared with other apps, `session` is the operation that opens another
 * authenticated session on the same account.
 */
export const ownerSession = async (app, token, operation = 'owner-session') => {
  const session = await api(app, '/functions/v1/odp-managed', { token, body: { operation } })
  assert(session.ok && session.did && session.accessJwt, `${app.id} did not open the member's account`)
  return session
}

/** The app's own sync of every home it reads, as the home's webhook asks for it. */
export async function syncHomes(app) {
  const result = await api(app, '/functions/v1/odp-bind', { token: app.webhookToken, body: { operation: 'scheduled' } })
  assert(result.ok, `${app.id} could not synchronize`)
  return result
}

/** What the app's Browse page asks for: the profiles with this headline, as the member sees them. */
export const browse = (app, token, headline) =>
  api(app, `/rest/v1/listings?select=id,headline&headline=eq.${encodeURIComponent(headline)}`, { token })

/** The app's link row for a profile (service role: not something a member reads). */
export async function link(app, did) {
  const rows = await api(app, `/rest/v1/odp_profile_links?select=did,active,source_home&did=eq.${encodeURIComponent(did)}`, { key: app.serviceKey })
  return rows[0]
}

export async function householdAbout(app, displayName) {
  const rows = await api(app, `/rest/v1/households?select=about&display_name=eq.${encodeURIComponent(displayName)}`, { key: app.serviceKey })
  return rows.map(row => row.about)
}

export async function eventually(label, read, accept, seconds = 90) {
  let last
  for (let attempt = 0; attempt < seconds / 2; attempt += 1) {
    last = await read()
    if (accept(last)) return last
    await new Promise(resolve => setTimeout(resolve, 2000))
  }
  assert.fail(`${label} did not happen in ${seconds} seconds (last: ${JSON.stringify(last)})`)
}
