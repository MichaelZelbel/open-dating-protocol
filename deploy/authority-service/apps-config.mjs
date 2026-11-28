// Per-app settings for the authority service. Pure: no environment reads at import, no side effects.
// Error and log text names an app id or a setting name, never a value, so no secret reaches a log.

const appIdPattern = /^[a-z][a-z0-9-]{1,40}$/
const legacyAppId = 'cherishly'
const legacyOrigin = 'https://cherishly.love'

// New name first, then the ODP_CHERISHLY_* name a running home may still use. Empty counts as unset.
const settingNames = {
  origin: ['ODP_APP_ORIGIN', 'ODP_CHERISHLY_ORIGIN'],
  supabaseUrl: ['ODP_APP_SUPABASE_URL', 'ODP_CHERISHLY_SUPABASE_URL'],
  supabasePublicKey: ['ODP_APP_SUPABASE_PUBLIC_KEY', 'ODP_CHERISHLY_SUPABASE_PUBLIC_KEY'],
  supabaseServiceKey: ['ODP_APP_SUPABASE_SERVICE_KEY', 'ODP_CHERISHLY_SUPABASE_SERVICE_KEY'],
  profilePublicJwk: ['ODP_APP_PUBLIC_JWK', 'ODP_CHERISHLY_APP_PUBLIC_JWK'],
  webhookUrl: ['ODP_APP_WEBHOOK_URL', 'ODP_CHERISHLY_WEBHOOK_URL'],
  webhookToken: ['ODP_APP_WEBHOOK_TOKEN', 'ODP_CHERISHLY_WEBHOOK_TOKEN'],
}

function setting(env, field) {
  const [current, old] = settingNames[field]
  return env[current] || env[old] || undefined
}

function definedOnly(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined))
}

function envWebhook(env) {
  const url = setting(env, 'webhookUrl')
  const token = setting(env, 'webhookToken')
  return url && token ? { url, token } : undefined
}

function envJwk(env) {
  const raw = setting(env, 'profilePublicJwk')
  if (!raw) return undefined
  try { return JSON.parse(raw) } catch { throw Error('The app public JWK setting is not valid JSON') }
}

function singleAppFromEnv(env) {
  const legacy = Object.values(settingNames).some(([, old]) => env[old])
  const id = env.ODP_APP_ID || (legacy ? legacyAppId : undefined)
  if (!id) throw Error('No app is configured (set ODP_APP_ID and its settings, or a partners file)')
  const isLegacy = !env.ODP_APP_ID
  return {
    [id]: definedOnly({
      type: 'supabase-adult',
      name: env.ODP_APP_NAME || (isLegacy ? 'Cherishly' : undefined),
      origin: setting(env, 'origin') || (isLegacy ? legacyOrigin : undefined),
      url: setting(env, 'supabaseUrl'),
      publicKey: setting(env, 'supabasePublicKey'),
      serviceKey: setting(env, 'supabaseServiceKey'),
      profilePublicJwk: envJwk(env),
      webhook: envWebhook(env),
    }),
  }
}

// The environment settings still describe one app when a partners file lists several:
// the home's app (ODP_APP_ID, or the legacy cherishly) gets its key, webhook and name from them.
function overlayEnvOnPartners(partners, env, warn) {
  const id = env.ODP_APP_ID || legacyAppId
  const jwk = envJwk(env)
  const webhook = envWebhook(env)
  const name = env.ODP_APP_NAME
  if (!jwk && !webhook && !name) return
  const partner = partners[id]
  if (!partner) {
    warn(`App settings (public JWK, webhook or name) are ignored: app ${id} is not in the partners file`)
    return
  }
  if (jwk) partner.profilePublicJwk = jwk
  if (webhook && !partner.webhook) partner.webhook = webhook
  if (name && !partner.name) partner.name = name
}

function validate(partners) {
  for (const [id, partner] of Object.entries(partners)) {
    if (!appIdPattern.test(id) || !/^https:\/\//.test(partner.origin)) throw Error(`Invalid configuration for app ${id}`)
    if (partner.type === 'supabase-adult') {
      if (!/^https:\/\//.test(partner.url) || !partner.publicKey || !partner.serviceKey) throw Error(`Invalid ${id} Supabase adapter`)
    } else if (partner.type === 'http-adult') {
      if (!/^https:\/\//.test(partner.verifyUrl) || !partner.secret) throw Error(`Invalid ${id} HTTP adapter`)
    } else throw Error(`Unsupported partner adapter ${id}`)
    if (partner.webhook !== undefined) {
      const { url, token } = partner.webhook ?? {}
      if (typeof url !== 'string' || !url || typeof token !== 'string' || !token) throw Error(`Invalid ${id} webhook`)
    }
  }
}

function chooseDefaultApp(partners, homeAppId) {
  if (homeAppId) {
    if (!appIdPattern.test(homeAppId)) throw Error('Invalid home app ID')
    return homeAppId
  }
  const ids = Object.keys(partners)
  if (ids.length === 1) return ids[0]
  // A home that lists several apps and sets no default has always defaulted to cherishly.
  return Object.hasOwn(partners, legacyAppId) ? legacyAppId : null
}

// The partners file's text. A file that is absent is the legacy single-app environment mode only when
// no path was set; a path the operator set that points at nothing stops the service, so an app taken
// out of the file is never brought back by the environment.
export function readPartnersFile({ file, explicit, fs }) {
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8')
  if (explicit) throw Error('The partners file is not there')
  return undefined
}

export function loadApps({ env, partnersJson, warn = console.error }) {
  let partners
  if (partnersJson === undefined) partners = singleAppFromEnv(env)
  else {
    try { partners = JSON.parse(partnersJson) } catch { throw Error('The partners file is not valid JSON') }
    if (!partners || typeof partners !== 'object' || Array.isArray(partners)) throw Error('The partners file must be an object of apps')
    overlayEnvOnPartners(partners, env, warn)
    if (Object.hasOwn(partners, legacyAppId) && partners[legacyAppId] && !partners[legacyAppId].name) partners[legacyAppId].name = 'Cherishly'
  }
  validate(partners)
  const webhooks = Object.fromEntries(Object.entries(partners).filter(([, partner]) => partner.webhook).map(([id, partner]) => [id, partner.webhook]))
  return { partners, defaultAppId: chooseDefaultApp(partners, env.ODP_HOME_APP_ID), webhooks }
}

// A browser page may use only the app it names. A request without a client header (a preflight, a public
// read) is allowed from any app's origin. `mismatch` says an Origin header is present and is not the
// origin of the app that will serve the request.
export function originPolicy(partners, defaultAppId, clientHeader, originHeader) {
  if (typeof originHeader !== 'string') return { allowOrigin: undefined, mismatch: false }
  const named = typeof clientHeader === 'string' && Object.hasOwn(partners, clientHeader) ? clientHeader : undefined
  const resolved = partners[named ?? clientHeader ?? defaultAppId]
  const allowOrigin = named
    ? (partners[named].origin === originHeader ? originHeader : undefined)
    : (Object.values(partners).some(partner => partner.origin === originHeader) ? originHeader : undefined)
  return { allowOrigin, mismatch: Boolean(resolved) && resolved.origin !== originHeader }
}

// A feed token (writer changes, profile directory, read credential) belongs to the app it was issued to.
// It serves only while that app is in the partners file, and only that app: a request that names another
// app with x-odp-client is refused rather than answered with the token's own app.
export function feedTokenPolicy(partners, tokenAppId, clientHeader) {
  if (typeof tokenAppId !== 'string' || !Object.hasOwn(partners, tokenAppId)) return { allowed: false, message: 'This dating client is not served by this home' }
  if (clientHeader !== undefined && clientHeader !== tokenAppId) return { allowed: false, message: 'This client token belongs to another dating client' }
  return { allowed: true }
}

export async function notifyWebhooks(webhooks, { fetchImpl = fetch, timeoutMs = 60000, log = console.error } = {}) {
  await Promise.allSettled(Object.entries(webhooks).map(async ([id, { url, token }]) => {
    try {
      const response = await fetchImpl(url, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ operation: 'scheduled' }), signal: AbortSignal.timeout(timeoutMs),
      })
      if (!response.ok) log(`Partner sync webhook for ${id} returned HTTP ${response.status}`)
    } catch (error) {
      log(`Partner sync webhook for ${id} failed`, error.name)
    }
  }))
}

// Tells the partner apps to sync soon after a directory change instead of at the next scheduled pull. Requests
// that arrive while a push is waiting or in flight share one follow-up push; failures are logged by notifyWebhooks.
export function createWebhookPusher(webhooks, { notify = notifyWebhooks, delayMs = 500 } = {}) {
  let timer = null
  let inFlight = false
  let again = false
  const run = async () => {
    timer = null
    inFlight = true
    try { await notify(webhooks) } catch (error) { console.error('Partner sync push failed', error.message) }
    inFlight = false
    if (again) { again = false; schedule() }
  }
  const schedule = () => { timer = setTimeout(run, delayMs); timer.unref?.() }
  return {
    request() {
      if (inFlight) again = true
      else if (!timer) schedule()
    },
  }
}
