// Drives one running Cherry Seed instance the way its page does: through its gateway, with plain requests.
// An app here is { id, apiBase, anonKey, serviceKey, webhookToken }.
import assert from 'node:assert/strict'
import { accountCallHeaders, OPEN_ACCOUNT, signUpData } from '../deploy/cherry-seed/app-page.mjs'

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
    data: signUpData({ name: person.name }),
  } })
  const session = await api(app, '/auth/v1/token?grant_type=password', { body: { email: person.email, password: person.password } })
  await rpc(app, 'finish_wizard', session.access_token, {
    p_household: { kind: 'single', me: { genders: ['Woman'] }, partners: [] },
    p_listing: { meet: ['Woman', 'Man'], open_to: person.openTo, where: ['vrchat'], headline: person.headline },
  })
  return session.access_token
}

/**
 * What the member's own app does at sign-in: opens the member's account and Space on the app's home (`owner-session`).
 * The page gets no key to the account. `xrpc` is how it reads and writes there: the app's server makes each call, and
 * the answer is the home's own. `type` is the kind of file when `body` is one.
 */
export async function ownerSession(app, token) {
  const session = await api(app, '/functions/v1/odp-managed', { token, body: OPEN_ACCOUNT })
  assert(session.ok && session.did && session.handle, `${app.id} did not open the member's account`)
  return { ...session, async xrpc(method, { query, body, type } = {}) {
    const response = await fetch(`${app.apiBase}/functions/v1/odp-managed`, {
      method: 'POST',
      headers: { apikey: app.anonKey, authorization: `Bearer ${token}`, ...accountCallHeaders(session, method, query),
        ...(body === undefined ? {} : { 'content-type': type ?? 'application/json' }) },
      body: body === undefined || type ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    })
    const text = await response.text()
    return { status: response.status, ok: response.ok, body: text ? JSON.parse(text) : undefined }
  } }
}

/**
 * What the app does once the wizard is finished: the profile and its listing go to the member's own Space at the home,
 * and the app's profile is linked to them. Returns the account with both records and `write`, which saves one of them.
 */
export async function saveProfile(app, token, headline) {
  const key = await rpc(app, 'rotate_assistant_key', token)
  const saved = await api(app, '/functions/v1/odp-managed', { body: { operation: 'assistant-create-profile', key, args: { listing: { headline } } } })
  assert(saved.ok, `${app.id} could not save the profile to the home`)
  const session = await ownerSession(app, token)
  const place = (collection) => ({ space: session.spaceUri, repo: session.did, collection })
  const only = async (collection) => {
    const { ok, status, body } = await session.xrpc('com.atproto.space.listRecords', { query: place(collection) })
    assert(ok && body.records.length === 1, `The home holds not one ${collection} record (HTTP ${status})`)
    return { ...body.records[0].value, key: body.records[0].rkey ?? body.records[0].uri.split('/').pop() }
  }
  const { key: profileKey, ...profile } = await only('com.opendatingprotocol.profile')
  const { key: listingKey, ...listing } = await only('com.opendatingprotocol.listing')
  assert.equal(profileKey, 'self')
  return { session, profile, listing, listingKey, async write(record, by = session) {
    const { ok, status, body } = await by.xrpc('com.atproto.space.putRecord', { body: {
      ...place(record.$type), rkey: record.$type === listing.$type ? listingKey : profileKey, record,
    } })
    assert(ok, `The home did not take the ${record.$type} record (HTTP ${status} ${body?.error ?? ''})`)
  } }
}

/** What the member chooses under "Which apps may show your profile": this app and the ones named here. */
export async function shareProfile(app, token, others) {
  const { sharing } = await api(app, '/functions/v1/odp-managed', { token, body: {
    operation: 'set-profile-sharing', mode: others.length ? 'selected' : 'cherishly-only', appIds: others.map(({ id }) => id),
  } })
  assert.deepEqual(sharing.appIds, [app.id, ...others.map(({ id }) => id)].sort())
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
