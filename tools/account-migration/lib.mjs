import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { pdsEndpoint, plcDocument, signerFromHex, updatePlc } from './plc.mjs'

export const DATING_SPACE_TYPE = 'com.opendatingprotocol.datingSpace'
export const CHAT_SPACE_TYPE = 'com.opendatingprotocol.chatSpace'
export const INTIMATE_SPACE_TYPE = 'com.opendatingprotocol.intimateSpace'
const MEMBERSPACE = 'com.atproto.memberspace.policy'
const PERSONALSPACE = 'com.atproto.personalspace.policy'
// The records a home writes itself from a Space's policy and member list. An import leaves them out and nobody can write them.
const PUBLISHED_COLLECTIONS = ['com.atproto.space.policy', 'com.atproto.memberspace.member']
export const STEPS = ['export', 'create-account', 'switch-identity', 'activate', 'import-spaces', 'verify']
const STAR = 'application/vnd.dasl.star'
const CAR = 'application/vnd.ipld.car'

export class HttpError extends Error {
  constructor(status, message, body) {
    super(message)
    this.status = status
    this.body = body
  }
}

// ---- small pure helpers (covered by migrate.test.mjs) --------------------------------

const sha256Hex = text => createHash('sha256').update(text).digest('hex')
export const didPattern = /^did:plc:[a-z2-7]{24}$/

/** Canonical JSON, so two copies of a record compare equal whatever their key order. */
export function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export const spaceUri = (did, skey, type = DATING_SPACE_TYPE) => `at:space/${did}/${type}/${skey}`

const base32 = bytes => {
  let bits = ''
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0')
  return bits.match(/.{1,5}/g).map(five => 'abcdefghijklmnopqrstuvwxyz234567'[Number.parseInt(five.padEnd(5, '0'), 2)]).join('')
}
/** The identifier of a file: CID version 1, raw bytes, SHA-256. */
export const blobCid = bytes => `b${base32(Buffer.concat([Buffer.from([1, 0x55, 0x12, 0x20]), createHash('sha256').update(bytes).digest()]))}`

/** The files a record uses. */
const blobRefs = value => {
  if (Array.isArray(value)) return value.flatMap(blobRefs)
  if (!value || typeof value !== 'object') return []
  return value.$type === 'blob' && value.ref?.$link ? [value.ref.$link] : Object.values(value).flatMap(blobRefs)
}

// ---- ALPHA-FORM CONVERTER ------------------------------------------------------------
// The one place in this repository that writes or reads a Spaces alpha address. A home on the alpha writes
// a Space as at://{authority}/space/{type}/{skey} (and a record in it with /{author}/{collection}/{rkey}
// after that); the beta writes at:space/{authority}/{type}/{skey}[/...]. The live homes may be moved from
// the alpha to the beta with this tool, so what it reads from an alpha home (an old export, a live answer)
// is converted on the way in, and what it sends to an alpha source (--source-alpha) is converted back.
// Only the addresses of Spaces and of records in them are converted. A record's own content is touched
// only when the operator asks for it (--convert-alpha-content), and then only a string value that is
// exactly such an address.
export const alphaToBeta = value => typeof value === 'string' ? value.replace(/^at:\/\/([^/]+)\/space\/(.+)$/, 'at:space/$1/$2') : value
export const betaToAlpha = value => typeof value === 'string' ? value.replace(/^at:space\/([^/]+)\/(.+)$/, 'at://$1/space/$2') : value
// Exactly one whole string that is an alpha-form Space address, or the address of a record in a Space
// (what a listing's profile field holds). Text that merely contains such an address is not one.
const ALPHA_ADDRESS = /^at:\/\/did:[a-z]+:[A-Za-z0-9._%:-]+\/space\/[A-Za-z0-9.-]+\/[A-Za-z0-9._:~-]+(?:\/did:[a-z]+:[A-Za-z0-9._%:-]+\/[A-Za-z0-9.-]+\/[A-Za-z0-9._:~-]+)?$/
/** Rewrites every string value that is exactly an alpha-form address to the beta form, nothing else (keys, text, numbers, blob references stay as they are). */
export function convertAlphaContent(value) {
  if (typeof value === 'string') return ALPHA_ADDRESS.test(value) ? alphaToBeta(value) : value
  if (Array.isArray(value)) return value.map(convertAlphaContent)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, convertAlphaContent(item)]))
  return value
}
// ---- end of the alpha-form converter -------------------------------------------------

export function parseSpaceUri(input, did) {
  const uri = alphaToBeta(input)
  const match = /^at:space\/(did:plc:[a-z2-7]{24})\/([A-Za-z0-9.-]+)\/([A-Za-z0-9._:~-]+)$/.exec(uri)
  if (!match || match[1] !== did) throw new Error(`Not a Space of ${did}: ${input}`)
  return { uri, type: match[2], skey: match[3] }
}

const SHORT_NAMES = new Map([['profile', [DATING_SPACE_TYPE, 'profile']], ['chats', [CHAT_SPACE_TYPE, 'chats']]])
/** A Space as an option names it: `profile`, `chats`, TYPE/KEY, or its whole address. */
export function namedSpace(input, did) {
  const [type, skey] = SHORT_NAMES.get(input) ?? (/^[A-Za-z0-9.-]+\/[^/]+$/.test(input) ? input.split('/') : [])
  return parseSpaceUri(type ? spaceUri(did, skey, type) : input, did)
}
/** The shortest form of a Space's address that the options accept. */
const shortName = (uri, did) => {
  const [type, skey] = uri.startsWith(`at:space/${did}/`) ? uri.split('/').slice(2) : []
  if (!type) return uri
  return [...SHORT_NAMES].find(([, name]) => name[0] === type && name[1] === skey)?.[0] ?? `${type}/${skey}`
}

// Chats and intimate tags: an app reads them only when it was named for exactly that Space.
const isPrivate = space => space.type === CHAT_SPACE_TYPE || space.type === INTIMATE_SPACE_TYPE

/**
 * The Space policy on the destination. A policy names apps by their client-metadata address, and that
 * address is different on the new home. The operator must say what replaces it; a policy that names
 * apps is never copied unchanged by accident.
 *
 * Chats: the only app a chat policy names is the member's backup home, and by default it is not carried
 * over, as a takeover does not carry it over either (docs/STANDBY-HOME.md): the backup belongs to the old
 * arrangement, its key leaves the identity in this move unless it is kept, and a backup that can no longer
 * take the account over must not go on reading the chats. It can be named again for the chats; an app that
 * could not read them at the old home is refused.
 *
 * Intimate tags arrive readable by their owner only. The service that decides who else reads them belongs to
 * the old home, and the member's app shares them again as a new revision. The same goes for every other Space
 * whose policy names such a service, or is of a kind this tool does not know.
 */
export function destinationPolicy(sourcePolicy, allowedApps, space = {}) {
  if (space.type === INTIMATE_SPACE_TYPE) {
    if (allowedApps?.length) throw new Error(`${space.uri} holds intimate tags. They arrive readable by their owner only, so no app can be named for them; the app shares them again from the new home.`)
    return { $type: PERSONALSPACE }
  }
  if (sourcePolicy?.$type && sourcePolicy.$type !== MEMBERSPACE) {
    if (allowedApps?.length) throw new Error(`The policy of ${space.uri ?? 'this Space'} has no app list (${sourcePolicy.$type}), so --allowed-app cannot name an app for it`)
    return { $type: PERSONALSPACE }
  }
  const policy = { ...sourcePolicy }
  const had = Array.isArray(sourcePolicy?.allowedApps) ? sourcePolicy.allowedApps : []
  if (space.type === CHAT_SPACE_TYPE) {
    const strangers = (allowedApps ?? []).filter(app => !had.includes(app))
    if (strangers.length) throw new Error(`${strangers.join(', ')} cannot read the chats at the old home, so this move does not let it read them at the new one. Only the backup home named there can be named again${had.length ? ` (${had.join(', ')})` : ', and none is'}.`)
    policy.allowedApps = allowedApps ?? []
    policy.publicWrite = false
  } else if (allowedApps !== undefined) policy.allowedApps = allowedApps
  else if (had.length) throw new Error(`The Space policy names allowed apps${space.uri ? ` (${space.uri})` : ''}. Say which apps the new home admits with --allowed-app (repeat it), or --allowed-app none.`)
  // An empty app list with public reads on would let any app read the Space (spec/PROTOCOL.md): never write that.
  if (!policy.allowedApps?.length && (policy.allowedApps || space.type === DATING_SPACE_TYPE)) policy.publicRead = false
  return policy
}

// A home fills in a policy's defaults when it stores it (the PDS's normalizePolicy), so what it was given and what it gives back differ.
const POLICY_DEFAULTS = {
  [MEMBERSPACE]: { publicRead: false, publicWrite: false, publishPolicy: false, publishMembers: false },
  'com.atproto.managedspace.policy': { publishPolicy: false },
}
export function samePolicy(a, b) {
  const whole = policy => ({ ...POLICY_DEFAULTS[policy?.$type], ...policy, ...(policy?.allowedApps ? { allowedApps: [...policy.allowedApps].sort() } : {}) })
  return sameRecords(whole(a), whole(b))
}
const readers = policy => {
  if (policy.allowedApps?.length) return `read by ${policy.allowedApps.join(' and ')}`
  if (policy.managingApp) return `read by whoever ${policy.managingApp} admits`
  return policy.publicRead ? 'readable by any app' : 'read by nobody but the account itself'
}

/** The new rotation list: the person's key first, the new home's keys, then any key the operator chose to keep. PLC allows five. */
export function rotationKeyList(recoveryDid, recommended, kept = []) {
  const list = [...new Set([recoveryDid, ...recommended, ...kept])]
  if (list.length > 5) throw new Error('An identity can have at most 5 rotation keys; keep fewer with --keep-rotation-key')
  return list
}

export function hostDid(origin) {
  return `did:web:${new URL(origin).host.replace(':', '%3A')}`
}

export function sameRecords(a, b) {
  return stable(a) === stable(b)
}

// ---- HTTP --------------------------------------------------------------------------

async function request(url, { method, body, headers, token, raw, timeout = 30000 } = {}) {
  const h = new Headers(headers)
  if (token) h.set('authorization', `Bearer ${token}`)
  let payload
  if (body !== undefined) {
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) payload = body
    else { payload = JSON.stringify(body); if (!h.has('content-type')) h.set('content-type', 'application/json') }
  }
  const response = await fetch(url, {
    method: method ?? (body === undefined ? 'GET' : 'POST'), headers: h, body: payload,
    redirect: 'error', signal: AbortSignal.timeout(timeout),
  })
  const bytes = Buffer.from(await response.arrayBuffer())
  if (response.status === 429) throw new HttpError(429, limitReached(new URL(url), response.headers))
  if (!response.ok) {
    const text = bytes.toString('utf8')
    const parsed = parseJson(text)
    throw new HttpError(response.status, `${new URL(url).pathname}: HTTP ${response.status} ${parsed?.error ?? ''} ${parsed ? parsed.message ?? '' : text.slice(0, 300)}`.trim(), parsed)
  }
  if (raw) return { bytes, headers: response.headers }
  const text = bytes.toString('utf8')
  const parsed = parseJson(text)
  if (text && parsed === undefined) throw new HttpError(response.status, `${new URL(url).pathname}: HTTP ${response.status}, but the answer is not JSON`)
  return parsed
}
const parseJson = text => { try { return JSON.parse(text) } catch { return undefined } }

function limitReached(url, headers) {
  const seconds = Number(headers.get('retry-after'))
  const until = seconds > 0 ? `about ${new Date(Date.now() + seconds * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'a few minutes from now'
  return `${url.host} accepts no more requests of this kind until ${until}: its rate limit is reached (${url.pathname.split('/').pop()}). Nothing is lost. Run the same command again then, and it goes on where it stopped. "Rate limits" in the README says how the operator of that home can lift the limit for this tool.`
}

const xrpc = (home, nsid, params) => `${home}/xrpc/${nsid}${params ? `?${new URLSearchParams(params)}` : ''}`

/** The calls to one home. `headers` go to this home only: that is how the destination's bypass key stays with the destination. */
function connect(home, { token, headers } = {}) {
  const call = (url, options) => request(url, { token, ...options, headers: { ...headers, ...options?.headers } })
  return {
    get: (nsid, params, options) => call(xrpc(home, nsid, params), options),
    post: (nsid, body, options) => call(xrpc(home, nsid), { method: 'POST', body, ...options }),
    send: (nsid, bytes, type) => call(xrpc(home, nsid), { body: bytes, headers: { 'content-type': type }, timeout: 120000 }),
    /** Pages through a list endpoint that answers with a cursor. */
    async* pages(nsid, params) {
      let cursor
      do {
        const page = await this.get(nsid, { ...params, limit: '100', ...(cursor ? { cursor } : {}) })
        yield page
        if (page.cursor && page.cursor === cursor) throw new Error(`${nsid} returned the same cursor twice`)
        cursor = page.cursor
      } while (cursor)
    },
  }
}

async function signIn(home, identifier, password, expectedDid, headers) {
  const created = await connect(home, { headers }).post('com.atproto.server.createSession', { identifier, password })
  if (created?.did !== expectedDid || !created.accessJwt) throw new Error('The home signed in with an unexpected account')
  return connect(home, { token: created.accessJwt, headers })
}
const atSource = config => signIn(config.source, config.sourceIdentifier, need(config.sourcePassword, 'ODP_MIGRATE_SOURCE_PASSWORD'), config.did)
const bypassHeaders = config => config.destBypassKey ? { 'x-ratelimit-bypass': config.destBypassKey } : undefined
const atDestination = config => signIn(config.dest, config.did, need(config.destPassword, 'ODP_MIGRATE_DEST_PASSWORD'), config.did, bypassHeaders(config))

/** Whether a home says no. A home that fails or is over its limit has said nothing. */
const refused = error => error instanceof HttpError && error.status >= 400 && error.status < 500 && error.status !== 429
/**
 * Whether nobody is there: no connection, no answer in time (this is how fetch reports the two), or only something in
 * front of the home answers, a web server that does not reach it or that sends a page where a home sends JSON. An
 * answer with the name of an error is the home's own (every XRPC error has one), whatever its status: it is there.
 */
const noAnswer = error => error.message === 'fetch failed' || error.name === 'TimeoutError'
  || (error instanceof HttpError && error.status !== 429 && typeof error.body?.error !== 'string'
    && (error.body === undefined || [502, 503, 504].includes(error.status)))
const silence = (config, error) => `The old home does not answer (${config.source}: ${error instanceof HttpError ? `HTTP ${error.status}${error.body === undefined ? ' without an answer of a home' : ''}` : error.message})`

// ---- configuration ------------------------------------------------------------------

/**
 * The app lists of --allowed-app. `SPACE=URL` belongs to exactly that Space. `URL` alone belongs to the one
 * ordinary Space of the move (checkAppLists), never to the chats or the intimate tags. `none` is an empty list.
 */
function allowedAppLists(values, did, allowInsecure) {
  const lists = new Map()
  for (const value of values) {
    const [, space, app] = /^(?!https?:)([^=]+)=(.*)$/i.exec(value) ?? [undefined, undefined, value]
    const key = space === undefined ? undefined : namedSpace(space, did).uri
    lists.set(key, [...lists.get(key) ?? [], app])
  }
  for (const [key, apps] of lists) {
    if (apps.length === 1 && apps[0] === 'none') { lists.set(key, []); continue }
    const wrong = apps.find(app => !(allowInsecure ? /^https?:\/\/./ : /^https:\/\/./).test(app))
    if (wrong !== undefined) throw new Error(`--allowed-app takes the https address of an app's client metadata, or none alone; it cannot use "${wrong}"`)
  }
  const allowedApps = lists.get(undefined)
  lists.delete(undefined)
  return { allowedApps, spaceApps: Object.fromEntries(lists) }
}

/** Every app list must belong to a Space of the move, and a list without a Space to its one ordinary Space. */
function checkAppLists(config, spaces) {
  const stray = Object.keys(config.spaceApps).filter(uri => !spaces.some(space => space.uri === uri))
  if (stray.length) throw new Error(`--allowed-app names ${stray.join(', ')}, which is not part of this move`)
  if (config.allowedApps === undefined) return
  const ordinary = spaces.filter(space => !isPrivate(space) && !config.spaceApps[space.uri])
  if (ordinary.length > 1) throw new Error(`--allowed-app without a Space belongs to one Space, and this move has ${ordinary.length} that could be meant (${ordinary.map(space => space.uri).join(', ')}). Write --allowed-app SPACE=URL for each.`)
  if (!ordinary.length && config.allowedApps.length) throw new Error('--allowed-app without a Space never names an app for chats or intimate tags. Write --allowed-app chats=URL to name one for the chats.')
}
const appsFor = (config, space) => config.spaceApps[space.uri] ?? (isPrivate(space) ? undefined : config.allowedApps)

/** The destination's own key that lifts its rate limits, from the environment or a file (the home's pds.env, or the key alone). */
function bypassKey(env) {
  let key = env.ODP_MIGRATE_DEST_BYPASS_KEY
  if (!key && env.ODP_MIGRATE_DEST_BYPASS_KEY_FILE) {
    const text = fs.readFileSync(env.ODP_MIGRATE_DEST_BYPASS_KEY_FILE, 'utf8')
    key = /^PDS_RATE_LIMIT_BYPASS_KEY=(.*)$/m.exec(text)?.[1] ?? text
  }
  key = key?.trim()
  // Checked here because the error for a bad header value would print the key.
  if (key && !/^[\x21-\x7e]+$/.test(key)) throw new Error('The rate-limit bypass key must be one word, or a file with the line PDS_RATE_LIMIT_BYPASS_KEY=')
  return key || undefined
}

/**
 * `options` come from flags, `env` from the environment. Passwords, the invite code and the recovery
 * key are read from the environment only, so they never appear in a process list or a shell history.
 */
export function buildConfig(options, env = process.env) {
  const need = (value, name) => { if (!value) throw new Error(`Missing ${name}`); return value }
  const did = need(options.did, '--did')
  if (!didPattern.test(did)) throw new Error('--did must be a did:plc identifier')
  const origin = (value, name) => {
    const url = new URL(need(value, name))
    if (url.protocol !== 'https:' && !options.allowInsecure) throw new Error(`${name} must be an https address`)
    return url.origin
  }
  const exportDir = path.resolve(need(options.exportDir, '--export-dir'))
  const spaces = (options.space?.length ? [...new Set(options.space)] : ['profile']).map(name => namedSpace(name, did))
  const leave = (options.leaveSpace ?? []).map(name => {
    if (name === 'public') return name
    const uri = alphaToBeta(name)
    // The one option that may name a Space of another account: records kept there can only be left behind.
    return /^at:space\/did:[^/]+\/[^/]+\/[^/]+$/.test(uri) ? uri : namedSpace(name, did).uri
  })
  const both = options.space?.length ? spaces.find(space => leave.includes(space.uri)) : undefined
  if (both) throw new Error(`${both.uri} is named with --space and with --leave-space`)
  if (options.convertAlphaContent && !options.sourceAlpha) throw new Error('--convert-alpha-content works only with --source-alpha: from a home on the beta the archive is imported unchanged')
  return {
    did,
    source: origin(options.source, '--source'),
    dest: origin(options.dest, '--dest'),
    plcUrl: need(options.plcUrl ?? 'https://plc.directory', '--plc-url').replace(/\/$/, ''),
    handle: options.handle,
    email: options.email,
    exportDir,
    statePath: path.resolve(options.stateFile ?? path.join(exportDir, 'migration-state.json')),
    spaces,
    spacesNamed: Boolean(options.space?.length),
    leave,
    overwrite: (options.overwriteDestination ?? []).map(name => name === 'public' ? name : namedSpace(name, did).uri),
    ...allowedAppLists(options.allowedApp ?? [], did, options.allowInsecure),
    sourceGone: Boolean(options.sourceGone),
    acceptStateLoss: Boolean(options.acceptStateLoss),
    sourceAlpha: Boolean(options.sourceAlpha),
    acceptAlphaContent: Boolean(options.acceptAlphaContent),
    convertAlphaContent: Boolean(options.convertAlphaContent),
    keepRotationKeys: options.keepRotationKey ?? [],
    recoveryKeyType: options.recoveryKeyType ?? 'k256',
    sourceIdentifier: env.ODP_MIGRATE_SOURCE_IDENTIFIER || did,
    sourcePassword: env.ODP_MIGRATE_SOURCE_PASSWORD,
    destPassword: env.ODP_MIGRATE_DEST_PASSWORD,
    inviteCode: env.ODP_MIGRATE_INVITE_CODE,
    recoveryKeyHex: env.ODP_MIGRATE_RECOVERY_KEY,
    destBypassKey: bypassKey(env),
    log: options.log ?? (message => console.log(message)),
  }
}

const moveOf = config => `${config.did} to ${config.dest}`
function loadState(config) {
  let state
  try { state = JSON.parse(fs.readFileSync(config.statePath, 'utf8')) } catch { return {} }
  if (state.move && state.move !== moveOf(config)) throw new Error(`${config.statePath} is the progress record of another move (${state.move}). Use another --export-dir for this one.`)
  return state
}
function saveState(config, edit) {
  const state = { ...loadState(config), move: moveOf(config) }
  edit(state)
  // Written beside the old one and moved over it, so an interruption never leaves half a progress record.
  write(`${config.statePath}.new`, JSON.stringify(state, null, 2))
  fs.renameSync(`${config.statePath}.new`, config.statePath)
}
const markDone = (config, step, detail) => saveState(config, state => { state[step] = { at: new Date().toISOString(), ...detail } })

// Keyed by the Space's address, not by its position in --space, so steps run with different flags can never mix Spaces up.
export const spaceKey = uri => sha256Hex(uri).slice(0, 16)
const spaceDir = (config, space) => path.join(config.exportDir, 'spaces', spaceKey(space.uri))
function exportedSpaceDir(config, space) {
  const dir = spaceDir(config, space)
  if (fs.existsSync(path.join(dir, 'records.json'))) return dir
  // An export made from an alpha home before the beta keyed its folder by the alpha-form address.
  const old = path.join(config.exportDir, 'spaces', spaceKey(betaToAlpha(space.uri)))
  if (fs.existsSync(path.join(old, 'records.json'))) return old
  throw new Error(`${space.uri} is not in the export at ${config.exportDir}; export it first`)
}
// What this tool asks an alpha source needs the alpha form; every answer from any source is read as beta.
const sourceSpace = (config, space) => config.sourceAlpha ? betaToAlpha(space.uri) : space.uri
const withBetaUri = item => item && typeof item === 'object' && 'uri' in item ? { ...item, uri: alphaToBeta(item.uri) } : item
const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, data, { mode: 0o600 }) }
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
/**
 * A complete new export lies in `ready` until it has taken the place of the earlier one. If that was interrupted, this
 * finishes it, so there is a complete export at every moment.
 */
function settleExport(config) {
  const ready = path.join(config.exportDir, 'ready')
  for (const name of ['repo.car', 'spaces', 'manifest.json']) {
    if (!fs.existsSync(path.join(ready, name))) continue
    fs.rmSync(path.join(config.exportDir, name), { recursive: true, force: true })
    fs.renameSync(path.join(ready, name), path.join(config.exportDir, name))
  }
  fs.rmSync(ready, { recursive: true, force: true })
}
function readManifest(config) {
  settleExport(config)
  const file = path.join(config.exportDir, 'manifest.json')
  if (!fs.existsSync(file)) throw new Error(`There is no complete export at ${config.exportDir}; run export first`)
  const manifest = readJson(file)
  if (manifest.did !== config.did) throw new Error(`${config.exportDir} holds the export of another account (${manifest.did})`)
  return { ...manifest, spaces: manifest.spaces.map(item => ({ ...item, ...parseSpaceUri(item.uri, manifest.did) })), left: manifest.left ?? [] }
}
const readRecords = file => Object.fromEntries(Object.entries(readJson(file)).map(([collection, list]) => [collection, list.map(withBetaUri)]))
const rkeyOf = record => record.rkey ?? record.uri.split('/').pop()
/** The records of an exported Space by their place in it (collection/rkey). */
const exportedRecords = dir => new Map(Object.entries(readRecords(path.join(dir, 'records.json'))).flatMap(([collection, list]) =>
  list.map(record => [`${collection}/${rkeyOf(record)}`, { collection, rkey: rkeyOf(record), value: record.value }])))
/** What was exported of a Space. The same content exported twice counts as the same export. */
const exportDigest = dir => sha256Hex(['records.json', 'blobs.json'].map(name => fs.readFileSync(path.join(dir, name), 'utf8')).join('\n'))

// ---- which Spaces move ---------------------------------------------------------------

/**
 * Every Space the account has at the old home, with the revision of what it wrote there (null: never written to).
 * An early alpha may not know listSpaces. It is then asked for the Spaces this run knows by name, their revision is
 * made from their records, and `complete` is false.
 */
async function sourceSpaces(config, source, known) {
  const found = []
  try {
    for await (const page of source.pages('com.atproto.space.listSpaces')) {
      for (const item of page.spaces) found.push({ uri: alphaToBeta(item.space), rev: item.repoRev ?? null })
    }
    return { found, complete: true }
  } catch (error) {
    if (!config.sourceAlpha || ![404, 501].includes(error.status)) throw error
  }
  for (const uri of new Set([...known, ...['profile', 'chats'].map(name => namedSpace(name, config.did).uri)])) {
    const space = sourceSpace(config, { uri })
    try { await source.get('com.atproto.space.getSpace', { space }) } catch (error) { if (refused(error)) continue; throw error }
    const records = []
    for await (const page of source.pages('com.atproto.space.listRecords', { space, repo: config.did })) records.push(...page.records.map(record => [record.collection, record.rkey, record.cid]))
    found.push({ uri, rev: sha256Hex(stable(records)) })
  }
  return { found, complete: false }
}

// A Space of another account matters only when this account wrote records in it.
const unmoved = (config, found, moved, left) => found.filter(({ uri, rev }) => !moved.some(space => space.uri === uri) && !left.includes(uri) && (uri.startsWith(`at:space/${config.did}/`) || rev))

/**
 * The Spaces of this move: those named with --space, otherwise the profile, the chats and the intimate tags. Any
 * other Space stops the move until the operator has named it or left it behind: switching the old home off loses it.
 */
export function chooseSpaces(config, found) {
  const own = found.filter(({ uri }) => uri.startsWith(`at:space/${config.did}/`) && !config.leave.includes(uri)).map(({ uri }) => parseSpaceUri(uri, config.did))
  const usual = own.filter(space => space.type === INTIMATE_SPACE_TYPE || [...SHORT_NAMES.keys()].includes(shortName(space.uri, config.did)))
  const moved = config.spacesNamed ? config.spaces : usual.sort((a, b) => Number(b.type === DATING_SPACE_TYPE) - Number(a.type === DATING_SPACE_TYPE))
  const absent = moved.filter(space => !own.some(({ uri }) => uri === space.uri))
  if (absent.length) throw new Error(`${absent.map(space => space.uri).join(', ')} is not at the old home`)
  if (!moved.length) throw new Error('The old home has no profile, no chats and no intimate tags of this account. Name the Space to move with --space.')
  const behind = unmoved(config, found, moved, config.leave)
  if (behind.length) {
    const foreign = behind.filter(({ uri }) => !own.some(space => space.uri === uri))
    const named = [...moved, ...behind.filter(item => !foreign.includes(item))].map(({ uri }) => `--space ${shortName(uri, config.did)}`)
    throw new Error([
      'These Spaces would stay behind on the old home, and be lost when it is switched off:',
      ...behind.map(item => `  ${item.uri}${foreign.includes(item) ? ' (records in a Space of another account: this tool cannot move them)' : ''}`),
      ...(foreign.length < behind.length ? [`To move them, name every Space of the move: ${named.join(' ')}`] : []),
      `To leave them behind on purpose: ${behind.map(({ uri }) => `--leave-space ${shortName(uri, config.did)}`).join(' ')}`,
    ].join('\n'))
  }
  checkAppLists(config, moved)
  return moved
}

/** What the old home holds, which of it moves, and with which policy. Reads only, and stops at everything that would stop the import later. */
async function prepare(config, source) {
  const { found, complete } = await sourceSpaces(config, source, [...config.spaces.map(space => space.uri), ...config.leave])
  if (!complete && !config.spacesNamed) throw new Error('This alpha home cannot list the Spaces of an account, so this tool cannot tell what else is there. Name every Space to move with --space.')
  if (!complete) config.log('WARNING: this alpha home cannot list the Spaces of an account. Only the Spaces named with --space move; make sure there are no others.')
  const spaces = []
  for (const space of chooseSpaces(config, found)) {
    const info = withBetaUri(await source.get('com.atproto.space.getSpace', { space: sourceSpace(config, space) }))
    const policy = destinationPolicy(info.policy, appsFor(config, space), space)
    if (space.type === CHAT_SPACE_TYPE && policy.allowedApps?.length && !config.keepRotationKeys.length) config.log('WARNING: a backup home is named for the chats, but its key is not kept in the identity (--keep-rotation-key). It could read the chats and never take the account over.')
    spaces.push({ ...space, rev: found.find(({ uri }) => uri === space.uri).rev, info, policy })
  }
  return { spaces, left: config.leave }
}
function describeSpace({ uri, type, info, policy }) {
  const lines = [`${uri}: at the new home ${readers(policy)}`]
  const backup = type === CHAT_SPACE_TYPE ? (info.policy.allowedApps ?? []).filter(app => !policy.allowedApps?.includes(app)) : []
  if (backup.length) lines.push(`  the backup home that reads the chats at the old home (${backup.join(', ')}) is not carried over; docs/ACCOUNT-MIGRATION.md says how to keep it or choose one again`)
  if (type === INTIMATE_SPACE_TYPE && info.policy.$type !== PERSONALSPACE) lines.push('  the intimate tags are shared again only when the app saves them at the new home')
  else if (info.policy.managingApp) lines.push(`  who else reads it was decided by ${info.policy.managingApp}, which is not carried over; the app that made this Space has to share it again`)
  return lines.join('\n')
}

const publicRevision = async (config, source) => {
  const commit = await source.get('com.atproto.sync.getLatestCommit', { did: config.did }).catch(error => { if (refused(error)) return undefined; throw error })
  return commit?.rev ?? null
}

/** What changed at the old home since the export. Nothing may be switched while this is not empty. */
async function sourceChanges(config, manifest, source) {
  if (manifest.repoRev === undefined) throw new Error('This export was made by an older version of this tool and does not say which revision it holds. Run export again.')
  const left = [...config.leave, ...manifest.left]
  const { found, complete } = await sourceSpaces(config, source, [...manifest.spaces.map(item => item.uri), ...left])
  if (!complete) config.log('WARNING: this alpha home cannot list the Spaces of an account, so a Space that nobody named would go unnoticed')
  const changes = []
  for (const item of manifest.spaces.filter(item => !left.includes(item.uri))) {
    const now = found.find(({ uri }) => uri === item.uri)
    if (!now) { changes.push(`${item.uri} is gone`); continue }
    if (now.rev !== item.rev) { changes.push(`${item.uri} was written to`); continue }
    const { policy } = await source.get('com.atproto.space.getSpace', { space: sourceSpace(config, item) })
    if (!samePolicy(policy, readJson(path.join(exportedSpaceDir(config, item), 'policy.json')).policy)) changes.push(`${item.uri} has another policy`)
    // Somebody admitted since the export changes neither the revision nor the policy, so the member list is asked for again.
    await refuseUnmovableState({ ...config, acceptStateLoss: config.acceptStateLoss || manifest.acceptStateLoss }, source, { ...item, info: { policy } })
  }
  changes.push(...unmoved(config, found, manifest.spaces, left).map(({ uri }) => `${uri} is not in the export`))
  if (!left.includes('public') && await publicRevision(config, source) !== manifest.repoRev) changes.push('the public repository was written to')
  return changes
}

// ---- the steps ---------------------------------------------------------------------

/**
 * The Space's host-side state (member list and other policy state, writers other than the owner) travels in
 * meta.star, but the destination can only be given the policy back. Rather than lose members silently, stop.
 */
async function refuseUnmovableSpaceState(bytes, config, space) {
  const { readSpaceMetaStar } = await import('@atproto/space')
  const archive = await readSpaceMetaStar((async function* () { yield new Uint8Array(bytes) })())
  const others = archive.writers.filter(writer => writer.did !== config.did)
  if ((archive.policyState.length || others.length) && !config.acceptStateLoss) {
    throw new Error(`${space.uri} has ${archive.policyState.length} policy-state entries and ${others.length} writer(s) besides the owner (for example a member list). This tool cannot move them, and the readers they admit would lose access. Re-admit them on the new home yourself and pass --accept-state-loss to continue.`)
  }
}

/**
 * The beta tool library cannot read the alpha's archives (their Space reference is in the old form), so for an
 * alpha source the member list comes from the home's own answer. Writers other than the owner cannot be listed
 * with the owner's login on the alpha, so only the member list is checked.
 */
async function refuseUnmovableAlphaMembers(config, space, source) {
  // Only this kind of policy has a member list; the home refuses the question for the others.
  if (space.info.policy.$type !== MEMBERSPACE) return
  const members = []
  for await (const page of source.pages('com.atproto.memberspace.listMembers', { space: sourceSpace(config, space) })) members.push(...page.members)
  if (members.length && !config.acceptStateLoss) {
    throw new Error(`${space.uri} has ${members.length} member(s) (a member list). This tool cannot move it, and the readers it admits would lose access. Re-admit them on the new home yourself and pass --accept-state-loss to continue.`)
  }
}

/** Stops at members and other writers of a Space, who cannot be moved. From a beta home it returns the archive that names them. */
async function refuseUnmovableState(config, source, space) {
  if (config.sourceAlpha) return refuseUnmovableAlphaMembers(config, space, source)
  const { bytes } = await source.get('com.atproto.space.exportSpaceMeta', { space: sourceSpace(config, space) }, { raw: true })
  await refuseUnmovableSpaceState(bytes, config, space)
  return bytes
}

/**
 * Only each record's own address is converted. A record whose content points at a Space in the alpha form
 * (a listing's profile field, for example) would arrive on the beta with an address that no longer resolves,
 * and changing the content would change the record, so stop rather than migrate it silently. A home that already
 * runs the beta can hold such records too, from a move with --accept-alpha-content.
 */
export function refuseAlphaAddressesInContent(records, config, space) {
  if (config.acceptAlphaContent) return
  const alphaInside = /at:\/\/did:[a-z]+:[^/\s"]+\/space\//
  const found = Object.values(records).flat().filter(record => alphaInside.test(JSON.stringify(record.value ?? record)))
  if (found.length) {
    throw new Error(`${found.length} record(s) in ${space.uri} hold a Spaces alpha address inside their content that this tool will not rewrite. ${config.sourceAlpha
      ? 'It rewrites only a value that is exactly an address, and only with --convert-alpha-content. Pass --convert-alpha-content to rewrite the exact-address values, or --accept-alpha-content to migrate them as they are and repair the addresses afterwards.'
      : 'This home already runs the beta, so its archive is imported unchanged. Let the app that owns the records correct them there and export again, or pass --accept-alpha-content to move them as they are: the addresses inside lead nowhere, at the old home as at the new one.'}`)
  }
}

/**
 * Everything in the export that would stop the import, checked without a home: at the end of the export, again right
 * before the identity moves, and before the first write to the new home. Found later, it would leave the account
 * live with an empty Space.
 */
function checkExport(config, manifest) {
  for (const item of manifest.spaces) {
    if (config.leave.includes(item.uri)) continue
    const dir = exportedSpaceDir(config, item)
    const records = readRecords(path.join(dir, 'records.json'))
    refuseAlphaAddressesInContent(records, { sourceAlpha: item.archive === 'records', acceptAlphaContent: config.acceptAlphaContent || manifest.acceptAlphaContent }, item)
    const files = readJson(path.join(dir, 'blobs.json')).map(blob => blob.cid)
    for (const cid of files) {
      const file = path.join(dir, 'blobs', cid)
      if (!fs.existsSync(file) || blobCid(fs.readFileSync(file)) !== cid) throw new Error(`The file ${cid} in the export of ${item.uri} is damaged: its content does not fit its name. Run export again.`)
    }
    for (const record of Object.values(records).flat()) {
      const lost = blobRefs(record.value).find(cid => !files.includes(cid))
      if (lost) throw new Error(`A record in ${item.uri} (${rkeyOf(record)}) uses the file ${lost}, which the old home does not list. Remove or replace it there with the app, then run export again.`)
    }
    plannedPolicy(config, manifest, item)
  }
  checkAppLists(config, manifest.spaces)
}
/** The policy a Space gets at the new home: from the apps named on this run, otherwise as the import or the export settled it. */
function plannedPolicy(config, manifest, space) {
  const apps = appsFor(config, space)
  const settled = loadState(config).spaces?.[spaceKey(space.uri)]?.policy ?? manifest.spaces.find(item => item.uri === space.uri)?.policy
  if (apps === undefined && settled) return settled
  return destinationPolicy(readJson(path.join(exportedSpaceDir(config, space), 'policy.json')).policy, apps, space)
}

/** 1. Read everything from the source home while the account is still active there. */
export async function exportAccount(config) {
  try { await readSource(config) } catch (error) {
    if (!noAnswer(error)) throw error
    throw new Error(`${silence(config, error)}. Nothing was changed, and an earlier export stays as it is. Run the same command again when that home is back. If it is gone for good, an account that create-account has already made at the new home can still move with the earlier export: run switch-identity --source-gone, then run.`)
  }
}
async function readSource(config) {
  const { log } = config
  loadState(config) // stops here already when the folder belongs to another move
  settleExport(config)
  const source = await atSource(config)
  const { spaces, left } = await prepare(config, source)
  // Written beside an earlier export and moved into its place at the end: a failed export never damages a good one.
  const staged = { ...config, exportDir: path.join(config.exportDir, 'unfinished') }
  fs.rmSync(staged.exportDir, { recursive: true, force: true })
  try {
    const repoRev = await publicRevision(config, source)
    const car = await source.get('com.atproto.sync.getRepo', { did: config.did }, { raw: true, timeout: 120000 })
    write(path.join(staged.exportDir, 'repo.car'), car.bytes)
    log(`exported the public repository (${car.bytes.length} bytes)`)
    const manifest = { did: config.did, source: config.source, repoRev, acceptAlphaContent: config.acceptAlphaContent, acceptStateLoss: config.acceptStateLoss, left, spaces: [] }
    for (const space of spaces) manifest.spaces.push(await exportSpace(staged, source, space))
    write(path.join(staged.exportDir, 'manifest.json'), JSON.stringify(manifest, null, 1))
    checkExport(staged, manifest)
    const changes = await sourceChanges(staged, manifest, source)
    if (changes.length) throw new Error(`The account was used while it was exported (${changes.join('; ')}). Run export again.`)
    fs.renameSync(staged.exportDir, path.join(config.exportDir, 'ready'))
    settleExport(config)
  } finally {
    fs.rmSync(staged.exportDir, { recursive: true, force: true })
  }
  markDone(config, 'export', { spaces: spaces.length })
}

async function exportSpace(config, source, space) {
  const { log } = config
  const dir = spaceDir(config, space)
  const ask = { space: sourceSpace(config, space), repo: config.did }
  log(describeSpace(space))
  const meta = await refuseUnmovableState(config, source, space)
  // From an alpha home no archive: the beta cannot import it, so the records themselves are read and written (see importSpaces).
  if (!config.sourceAlpha) {
    write(path.join(dir, 'meta.star'), meta)
    // A Space that was made but never written to has no archive.
    if (space.rev) {
      const star = await source.get('com.atproto.space.getRepo', ask, { raw: true, timeout: 120000 })
      write(path.join(dir, 'space.star'), star.bytes)
    }
  }
  write(path.join(dir, 'policy.json'), JSON.stringify(space.info))
  const blobs = []
  for await (const page of source.pages('com.atproto.space.listBlobs', ask)) {
    for (const cid of page.cids) {
      // The source is another party's server: a blob name is used as a file name, so it must be a plain CID.
      if (typeof cid !== 'string' || !/^b[a-z2-7]{20,120}$/.test(cid)) throw new Error('The source listed a blob with an invalid identifier; refusing to continue')
      const blob = await source.get('com.atproto.space.getBlob', { ...ask, cid }, { raw: true, timeout: 120000 })
      if (blobCid(blob.bytes) !== cid) throw new Error(`The old home sent a damaged file (${cid} in ${space.uri}): its content does not fit its name. Nothing was moved. Run the command again; if it stays, the file has to be replaced there with the app first.`)
      write(path.join(dir, 'blobs', cid), blob.bytes)
      blobs.push({ cid, mime: blob.headers.get('content-type') ?? 'application/octet-stream', size: blob.bytes.length })
    }
  }
  write(path.join(dir, 'blobs.json'), JSON.stringify(blobs, null, 1))
  // Every record of the Space is read, whatever its collection: the archive holds them all, so verify has to compare them all.
  const records = {}
  for await (const page of source.pages('com.atproto.space.listRecords', ask)) {
    for (const record of page.records) {
      if (typeof record.collection !== 'string' || !/^[A-Za-z0-9.-]+$/.test(record.collection)) throw new Error('The source listed a record with an invalid collection name; refusing to continue')
      if (PUBLISHED_COLLECTIONS.includes(record.collection)) continue
      const value = config.convertAlphaContent ? convertAlphaContent(record.value) : record.value
      ;(records[record.collection] ??= []).push({ ...withBetaUri(record), value })
    }
  }
  write(path.join(dir, 'records.json'), JSON.stringify(records, null, 1))
  const counts = Object.entries(records).map(([name, list]) => `${list.length} ${name.split('.').pop()}`).join(', ') || 'no record'
  log(`exported ${space.uri}: ${counts}, ${blobs.length} blob(s)`)
  return {
    uri: space.uri, type: space.type, skey: space.skey, dir: spaceKey(space.uri), archive: config.sourceAlpha ? 'records' : 'star', rev: space.rev, policy: space.policy,
    blobs: blobs.length, records: Object.fromEntries(Object.entries(records).map(([name, list]) => [name, list.length])),
  }
}

/** 2. Create the same-DID account on the destination (it starts deactivated) and load the public repo. */
export async function createAccount(config) {
  const { log } = config
  const manifest = readManifest(config)
  const source = await atSource(config)
  const state = loadState(config)
  let dest
  if (!state['create-account']) {
    const auth = await source.get('com.atproto.server.getServiceAuth', { aud: hostDid(config.dest), lxm: 'com.atproto.server.createAccount' })
    try {
      const created = await connect(config.dest, { token: auth.token, headers: bypassHeaders(config) }).post('com.atproto.server.createAccount', {
        did: config.did, handle: need(config.handle, '--handle'), email: need(config.email, '--email'),
        password: need(config.destPassword, 'ODP_MIGRATE_DEST_PASSWORD'), inviteCode: need(config.inviteCode, 'ODP_MIGRATE_INVITE_CODE'),
      })
      if (created?.did !== config.did || !created.accessJwt) throw new Error('The destination created an unexpected account')
      dest = connect(config.dest, { token: created.accessJwt, headers: bypassHeaders(config) })
      markDone(config, 'create-account', { handle: created.handle })
      log(`created the account on ${config.dest} as ${created.handle} (deactivated)`)
    } catch (error) {
      // A repeat after a lost progress record: the account is already there, carry on from it.
      if (!refused(error) || !/already|exist|taken/i.test(error.message)) throw error
      dest = await atDestination(config).catch(cause => {
        throw cause.status === 401 ? new Error(`${config.dest} says "${error.message}", and ODP_MIGRATE_DEST_PASSWORD is not its password there. Nothing was changed. Either the handle is taken, or the account lived on that home before; its operator can tell.`) : cause
      })
      await refuseEarlierTime(config, dest)
      markDone(config, 'create-account', { resumed: true })
      log('the account already exists on the destination; continuing with it')
    }
  } else {
    dest = await atDestination(config)
  }
  const overwrite = config.overwrite.includes('public')
  if (overwrite || !publicImported(config, manifest)) {
    const status = await dest.get('com.atproto.server.checkAccountStatus')
    // Nobody wrote to it since this tool's own import: replacing that with a newer export loses nothing.
    const untouched = state['import-repo']?.destRev && state['import-repo'].destRev === await publicRevision(config, dest)
    if (status.activated && status.indexedRecords > 0 && !overwrite && !untouched) {
      throw new Error('The account is already in use at the new home, and importing its public repository again would delete every public record written there since. Nothing was changed. If the old home holds public records that the new one lacks, add them with the app and pass --leave-space public; --overwrite-destination public replaces the public repository at the new home with the export.')
    }
    await dest.send('com.atproto.repo.importRepo', fs.readFileSync(path.join(config.exportDir, 'repo.car')), CAR)
    markDone(config, 'import-repo', { rev: manifest.repoRev, destRev: await publicRevision(config, dest) })
    log('imported the public repository')
  }
  await movePublicFiles(config, source, dest)
}
/**
 * Before the identity moves, this tool has made no Space at the new home. One that is there was left from an earlier
 * time of this account at that home, and would go live again with its old content and for its old readers.
 */
async function refuseEarlierTime(config, dest) {
  if (new URL(pdsEndpoint(await plcDocument(config.plcUrl, config.did))).origin === config.dest) return
  const old = []
  for await (const page of dest.pages('com.atproto.space.listSpaces')) old.push(...page.spaces.map(item => item.space))
  if (old.length) throw new Error(`${config.dest} still has an account of this identity from an earlier time, with these Spaces: ${old.join(', ')}. They would be readable again as they were then. Nothing was changed. They can hold chats that exist nowhere else: save what is needed, let the operator of that home delete the old account, and run the same command again.`)
}
/** Whether the new home got the public repository of this export. An older version of this tool kept no revision; what it recorded as done stays done. */
function publicImported(config, manifest) {
  const imported = loadState(config)['import-repo']
  return Boolean(imported) && (imported.rev === undefined || imported.rev === manifest.repoRev || [...config.leave, ...manifest.left].includes('public'))
}

const inWords = bytes => bytes < 1e6 ? `${bytes} bytes` : `${(bytes / 1e6).toFixed(1)} MB (${bytes} bytes)`
const raiseLimit = bytes => `The operator of the new home can raise that limit (PDS_BLOB_UPLOAD_LIMIT, at least ${bytes}, then restart the home); then run the same command again, and it goes on where it stopped.`
/** The import sends the files after the identity has moved, so what the new home will not take has to be known before. */
async function refuseTooLargeFiles(config, manifest, dest) {
  const { blobUploadLimit: limit } = await dest.get('com.atproto.server.describeServer')
  if (!limit) return
  const large = manifest.spaces.filter(item => !config.leave.includes(item.uri)).flatMap(item =>
    readJson(path.join(exportedSpaceDir(config, item), 'blobs.json')).filter(blob => blob.size > limit).map(blob => ({ ...blob, space: shortName(item.uri, config.did) })))
  if (!large.length) return
  throw new Error(`The new home takes files of at most ${inWords(limit)}, and ${large.length} file(s) of the account are larger: ${large.map(({ cid, mime, size, space }) => `${cid} (${mime}, ${inWords(size)}, in ${space})`).join(', ')}. The identity was not moved. ${raiseLimit(Math.max(...large.map(({ size }) => size)))} Or replace the file at the old home with the app, then run export, create-account and switch-identity again.`)
}

/** The files the public repository uses are not in its archive. The new home says which it lacks. */
async function movePublicFiles(config, source, dest) {
  let moved = 0
  for await (const page of dest.pages('com.atproto.repo.listMissingBlobs')) {
    for (const { cid } of page.blobs) {
      const blob = await source.get('com.atproto.sync.getBlob', { did: config.did, cid }, { raw: true, timeout: 120000 }).catch(error => { if (refused(error)) return undefined; throw error })
      if (!blob) { config.log(`WARNING: the old home does not have the public file ${cid} any more, so it cannot move`); continue }
      await uploadBlob(dest, blob.bytes, blob.headers.get('content-type') ?? 'application/octet-stream', cid)
      moved += 1
    }
  }
  if (moved) config.log(`moved ${moved} public file(s)`)
}
async function uploadBlob(dest, bytes, mime, cid) {
  const uploaded = await dest.send('com.atproto.repo.uploadBlob', bytes, mime).catch(error => {
    if (error.status !== 413) throw error
    throw new Error(`The new home does not take the file ${cid}: its ${inWords(bytes.length)} are more than it allows for one file. ${raiseLimit(bytes.length)} If the identity has moved already, switch-back takes it to the old home again.`)
  })
  if (uploaded.blob?.ref?.$link !== cid) throw new Error(`Blob ${cid} came back with a different identifier`)
}

/**
 * 3. Point the identity at the destination, signed with the person's own recovery key. The destination's
 * recommended signing and key-agreement keys replace the source's, and the recovery key stays first in the
 * rotation list. Nothing is sent when the identity already points at the destination.
 */
export async function switchIdentity(config) {
  const { log } = config
  const signer = await signerFromHex(need(config.recoveryKeyHex, 'ODP_MIGRATE_RECOVERY_KEY'), config.recoveryKeyType)
  const dest = await atDestination(config)
  const recommended = await dest.get('com.atproto.identity.getRecommendedDidCredentials')
  const current = await plcDocument(config.plcUrl, config.did)
  // A home reinstalled on the same hostname keeps the address but has new keys, so the address alone
  // does not prove the identity already points at the destination: its keys must be the destination's too.
  const hasKey = (document, method) => {
    const want = recommended.verificationMethods?.[method]
    return !want || document.verificationMethod?.find(item => item.id.endsWith(`#${method}`))?.publicKeyMultibase === want.replace(/^did:key:/, '')
  }
  if (new URL(pdsEndpoint(current)).origin === config.dest && hasKey(current, 'atproto') && hasKey(current, 'atproto_kem')) {
    log('the identity already points at the destination')
  } else {
    await checkBeforeSwitch(config, dest)
    const recoveryDid = signer.did()
    await updatePlc(config.plcUrl, config.did, signer, data => {
      if (!data.rotationKeys.includes(recoveryDid)) throw new Error('The recovery key is not a rotation key of this identity')
      const names = recommended.alsoKnownAs ?? []
      if (!names.length || names.some(name => !/^at:\/\/[a-z0-9.-]+$/i.test(name) || /\.invalid$/i.test(name))) {
        throw new Error(`The destination recommends no usable handle (${JSON.stringify(names)}); fix the handle on the destination first`)
      }
      const keptKeys = config.keepRotationKeys ?? []
      // Kept, not added: a mistyped key, or one that was taken off the identity, must not get power over it.
      const unknownKeys = keptKeys.filter(key => !data.rotationKeys.includes(key))
      if (unknownKeys.length) throw new Error(`--keep-rotation-key names ${unknownKeys.join(', ')}, which is not a rotation key of this identity, so it cannot be kept. The identity was not moved. Its keys now: ${data.rotationKeys.join(', ')}. Correct the option or leave it out, then run the same command again.`)
      const droppedKeys = data.rotationKeys.filter(key => key !== recoveryDid && !recommended.rotationKeys.includes(key) && !keptKeys.includes(key))
      if (droppedKeys.length) log(`replacing: rotation key(s) ${droppedKeys.join(', ')} are not carried over (the old home's key must go; keep another party's key such as a standby home's with --keep-rotation-key)`)
      const droppedNames = (data.alsoKnownAs ?? []).filter(name => !names.includes(name))
      const droppedServices = Object.keys(data.services ?? {}).filter(id => !(id in recommended.services))
      // Kept for switch-back, before the update is sent. A home reinstalled at the same address is no way back.
      if (new URL(data.services.atproto_pds.endpoint).origin !== config.dest) saveState(config, state => { state.before = Object.fromEntries(IDENTITY_FIELDS.map(name => [name, data[name]])) })
      if (droppedNames.length || droppedServices.length) log(`replacing: handle(s) ${droppedNames.join(', ') || 'none'}, service(s) ${droppedServices.join(', ') || 'none'} are not carried over`)
      return {
        ...data,
        rotationKeys: rotationKeyList(recoveryDid, recommended.rotationKeys, keptKeys),
        verificationMethods: recommended.verificationMethods,
        alsoKnownAs: recommended.alsoKnownAs,
        services: recommended.services,
      }
    })
    log('signed and sent the identity update')
  }
  const after = await plcDocument(config.plcUrl, config.did)
  if (new URL(pdsEndpoint(after)).origin !== config.dest) throw new Error('The identity does not point at the destination after the update')
  for (const method of ['atproto', 'atproto_kem']) {
    if (!hasKey(after, method)) throw new Error(`The identity's ${method} key is not the destination's`)
  }
  log(`identity now served by ${config.dest}, ${(after.alsoKnownAs ?? []).join(' ')}`)
  markDone(config, 'switch-identity', {})
}

const IDENTITY_FIELDS = ['rotationKeys', 'verificationMethods', 'alsoKnownAs', 'services']
/**
 * The way back while the old account still exists, for a new home that fails or turns out to be the wrong one: the
 * identity gets exactly the entry it had before switch-identity, signed with the person's own recovery key.
 */
export async function switchBack(config) {
  const { log } = config
  const { before } = loadState(config)
  if (!before) throw new Error(`${config.statePath} does not say what the identity was before this tool moved it, so there is nothing to go back to`)
  const signer = await signerFromHex(need(config.recoveryKeyHex, 'ODP_MIGRATE_RECOVERY_KEY'), config.recoveryKeyType)
  const source = await atSource(config)
  const { verificationMethods } = await source.get('com.atproto.identity.getRecommendedDidCredentials')
  if (verificationMethods?.atproto !== before.verificationMethods.atproto) throw new Error(`The account at ${config.source} has another signing key than the identity had before the move, so that home could not serve it. The identity was not changed.`)
  const homeOf = async () => new URL(pdsEndpoint(await plcDocument(config.plcUrl, config.did))).origin
  const home = await homeOf()
  if (home !== config.source) {
    if (home !== config.dest) throw new Error(`The identity points at ${home}, which is neither home of this move. It was not changed.`)
    await updatePlc(config.plcUrl, config.did, signer, data => ({ ...data, ...before }))
    if (await homeOf() !== config.source) throw new Error('The identity does not point at the old home after the update')
  }
  // The old account is switched off when deactivate-source has run already.
  await source.post('com.atproto.server.activateAccount')
  log(`the identity is served by ${config.source} again, as before the move. What was written at ${config.dest} since then stays there`)
  try {
    await (await atDestination(config)).post('com.atproto.server.deactivateAccount', {})
    log(`switched the account at ${config.dest} off. Before another move to that home, its operator has to delete it`)
  } catch (error) {
    log(`WARNING: the account at ${config.dest} could not be switched off (${error.message}). Its operator can delete it`)
  }
  // The next move starts from the beginning.
  saveState(config, state => { for (const key of Object.keys(state)) if (!['move', 'export'].includes(key)) delete state[key] })
}

/** The last moment to stop without a trace: once the identity has moved, the account is live at the new home with what the export holds. */
async function checkBeforeSwitch(config, dest) {
  const manifest = readManifest(config)
  checkExport(config, manifest)
  if (!publicImported(config, manifest)) throw new Error('The public repository of this export is not on the new home yet; run create-account first')
  await refuseEarlierTime(config, dest)
  await refuseTooLargeFiles(config, manifest, dest)
  let changes
  try {
    changes = await sourceChanges(config, manifest, await atSource(config))
  } catch (error) {
    if (!noAnswer(error)) throw error
    if (!config.sourceGone) throw new Error(`${silence(config, error)}, so nobody can tell whether the account was used after the export. The identity was not moved. If that home is only down for a while, run the same command again later. If it is gone for good, run switch-identity --source-gone to move with the export as it is, then run.`)
    config.log(`WARNING: ${silence(config, error)}; moving with the export as it is`)
    return
  }
  if (changes.length) throw new Error(`The account was used at the old home after the export (${changes.join('; ')}). The identity was not moved. Run export again, then create-account and switch-identity.`)
}

/** 4. Activate. The destination refuses to create a Space on a deactivated account, so this comes before the Spaces. */
export async function activate(config) {
  const dest = await atDestination(config)
  await dest.post('com.atproto.server.activateAccount')
  config.log('activated the account on the destination')
  markDone(config, 'activate', {})
}

/** The Spaces a step works on: those named on this run, otherwise every exported one that is not left behind. */
const spacesOf = (config, manifest) => config.spacesNamed ? config.spaces : manifest.spaces.filter(item => !config.leave.includes(item.uri))

const revisionOf = async (dest, space, did) => {
  const answer = await dest.get('com.atproto.space.getLatestCommit', { space: space.uri, repo: did }).catch(error => { if (error.body?.error === 'RepoNotFound') return undefined; throw error })
  return answer?.commit.rev ?? null
}

/**
 * What the new home holds in a Space now, or null when it has no such Space. `touched` are the records somebody
 * wrote or deleted there after the revision `since`. Without one, they are the records that were changed or deleted
 * after they had been written once: importRepo starts the home's list of writes anew, and a record that this tool
 * wrote and that is otherwise now was changed by somebody else.
 */
async function heldSpace(config, dest, space, since) {
  const ask = { space: space.uri, repo: config.did }
  let policy
  try {
    policy = (await dest.get('com.atproto.space.getSpace', { space: space.uri })).policy
  } catch (error) {
    if (error.body?.error === 'SpaceNotFound') return null
    throw error
  }
  // Read first: a write that comes in while the records are listed then counts as made after this revision.
  const rev = await revisionOf(dest, space, config.did)
  const records = new Map()
  for await (const page of dest.pages('com.atproto.space.listRecords', ask)) {
    for (const record of page.records) if (!PUBLISHED_COLLECTIONS.includes(record.collection)) records.set(`${record.collection}/${record.rkey}`, record)
  }
  const touched = new Set()
  if (rev) {
    for await (const page of dest.pages('com.atproto.space.listRepoOps', { ...ask, excludeValues: 'true', ...(since ? { since } : {}) })) {
      for (const op of page.ops) if (since || op.prev) touched.add(`${op.collection}/${op.rkey}`)
    }
  }
  return { policy, records, rev, touched }
}

/** The records (collection/rkey) that are not the same on both sides, whichever side they are on. */
const differences = (exported, held) => [...new Set([...exported.keys(), ...held.keys()])]
  .filter(key => !exported.has(key) || !held.has(key) || !sameRecords(held.get(key).value, exported.get(key).value))

/** 5. Create each Space with its policy, import its private data, then upload the blobs (after the import, or garbage collection can remove them). */
export async function importSpaces(config) {
  const manifest = readManifest(config)
  const spaces = spacesOf(config, manifest)
  for (const space of spaces) exportedSpaceDir(config, space)
  const stray = config.overwrite.find(name => name !== 'public' && !spaces.some(space => space.uri === name))
  if (stray) throw new Error(`--overwrite-destination names ${stray}, which is not part of this import`)
  checkExport(config, manifest)
  const dest = await atDestination(config)
  for (const space of spaces) await importSpace(config, manifest, dest, space)
  markDone(config, 'import-spaces', {})
}

const destroys = (space, config) => `To replace everything in this Space at the new home with the export, and destroy what was written there, pass --overwrite-destination ${shortName(space.uri, config.did)}.`

/**
 * importRepo replaces the whole Space, so a Space is imported once. What is finished is on record and skipped, and
 * a Space that holds anything the export does not hold is not touched without --overwrite-destination.
 */
async function importSpace(config, manifest, dest, space) {
  const { log } = config
  const dir = exportedSpaceDir(config, space)
  const digest = exportDigest(dir)
  const earlier = loadState(config).spaces?.[spaceKey(space.uri)]
  // Asked again after a stop, an overwrite whose records are already in goes on with the files instead of starting over.
  const overwrite = config.overwrite.includes(space.uri) && !(earlier?.export === digest && earlier.overwritten && !earlier.finished)
  let progress = earlier?.export === digest && !overwrite ? earlier : { ...earlier, export: digest, records: undefined, uploaded: [], finished: undefined, overwritten: undefined }
  const save = change => { progress = { ...progress, ...change }; saveState(config, state => { (state.spaces ??= {})[spaceKey(space.uri)] = progress }) }
  if (progress.finished) return log(`${space.uri} was imported on ${progress.finished}: skipped, what was written there since stays as it is`)

  const policy = plannedPolicy(config, manifest, space)
  let held = await heldSpace(config, dest, space, earlier?.rev)
  if (held) log(`${space.uri} already exists on the destination`)
  else {
    if (earlier?.rev !== undefined && !overwrite) throw new Error(`${space.uri} was deleted at the new home since it was imported. Nothing was changed. To leave it deleted pass --leave-space ${shortName(space.uri, config.did)}, to bring it back as the export holds it --overwrite-destination ${shortName(space.uri, config.did)}.`)
    await dest.post('com.atproto.space.createSpace', { spaceType: space.type, skey: space.skey, policy })
    log(`created ${space.uri}: ${readers(policy)}`)
    held = await heldSpace(config, dest, space)
  }
  // The import does not touch a policy, so one that the account changed there since an earlier import is no reason to stop.
  if (!samePolicy(held.policy, policy) && !(earlier?.policy && samePolicy(earlier.policy, policy))) throw new Error(`The destination policy for ${space.uri} does not match the migration policy (it is ${readers(held.policy)}, and this move says ${readers(policy)}); reconcile it before importing the private records`)

  const records = exportedRecords(dir)
  const blobs = new Map(readJson(path.join(dir, 'blobs.json')).map(blob => [blob.cid, blob]))
  // A home takes a limited number of files a day, so each one is on record as soon as it is there.
  const upload = async cid => {
    if (progress.uploaded.includes(cid)) return
    await uploadBlob(dest, fs.readFileSync(path.join(dir, 'blobs', cid)), blobs.get(cid).mime, cid)
    save({ uploaded: [...progress.uploaded, cid] })
  }
  if (!progress.records) {
    const differs = differences(records, held.records)
    // Whose doing a difference is: after an import is on record, the home's list of writes since then says it. Before that,
    // this export can have written nothing but what it holds, so what is otherwise at the new home is the account's.
    const isTheirs = key => held.touched.has(key) || Boolean(earlier?.rev ? earlier.kept?.includes(key) : held.records.has(key))
    const theirs = overwrite ? [] : differs.filter(isTheirs)
    const rest = overwrite ? differs : differs.filter(key => !isTheirs(key))
    const unclear = overwrite || earlier?.rev || earlier?.export === digest ? [] : theirs.filter(key => records.has(key) && !held.touched.has(key))
    if (unclear.length) throw new Error(`${space.uri} holds ${unclear.length} record(s) that are otherwise in the export (${unclear.slice(0, 5).join(', ')}${unclear.length > 5 ? ', ...' : ''}), and this tool cannot tell whether an unfinished import of an earlier export or the account wrote them. Nothing was changed. ${destroys(space, config)}`)
    if (overwrite && held.records.size) log(`overwriting ${space.uri} at the new home as asked: ${differs.length} record(s) there change, disappear or come back`)
    if (!rest.length) {
      if (records.size) log(`${space.uri} already holds everything the export holds`)
    } else if (fs.existsSync(path.join(dir, 'space.star'))) {
      if (theirs.length) throw new Error(`${space.uri} was used at the new home: ${theirs.length} record(s) were written or deleted there. Importing it now would replace the whole Space with the export and destroy that. Nothing was changed. ${destroys(space, config)}`)
      // The last look before everything there is replaced: a home has no import that stops by itself when somebody wrote meanwhile.
      if (await revisionOf(dest, space, config.did) !== held.rev) throw new Error(`${space.uri} was written to at the new home while this was running. Nothing was changed. The account must not be used until the move is done; run the same command again then.`)
      // Beta to beta: the source's own archive goes in whole, then the blobs (the destination collects a blob nothing references).
      await dest.send('com.atproto.space.importRepo', fs.readFileSync(path.join(dir, 'space.star')), STAR)
      log(`imported the private records of ${space.uri}`)
    } else {
      // From the alpha: its archive cannot be imported, so every record is written one by one, its blobs first. That
      // can take several runs, and what the account changed at the new home in between is left as it is.
      const needed = new Set(rest.flatMap(key => blobRefs(records.get(key)?.value)))
      // A file that was sent ahead of a record that then was not written can be gone again.
      save({ uploaded: progress.uploaded.filter(cid => !needed.has(cid)) })
      for (const key of rest) {
        const { collection, rkey, value } = records.get(key) ?? held.records.get(key)
        const place = { space: space.uri, repo: config.did, collection, rkey }
        if (!records.has(key)) { await dest.post('com.atproto.space.deleteRecord', place); continue }
        for (const cid of blobRefs(value)) await upload(cid)
        await dest.post('com.atproto.space.putRecord', { ...place, validate: false, record: value })
      }
      log(`wrote ${rest.length} private record(s) one by one (the alpha's archive cannot be imported)`)
    }
    if (theirs.length) log(`left ${theirs.length} record(s) as the account wrote or deleted them at the new home`)
    // The account can have written there while this was running, which takes hours from an alpha home.
    const now = await heldSpace(config, dest, space)
    const kept = differences(records, now.records).filter(key => now.touched.has(key) || theirs.includes(key))
    save({ records: new Date().toISOString(), rev: now.rev, policy, kept, overwritten: overwrite || undefined })
  }
  for (const cid of blobs.keys()) await upload(cid)
  log(`uploaded ${blobs.size} blob(s), every identifier matches`)
  save({ finished: new Date().toISOString() })
}

/** 6. Read everything back from the destination and compare it with the export. Returns the list of problems. */
export async function verify(config) {
  const { log } = config
  const dest = await atDestination(config)
  const problems = []
  const check = (ok, message) => { log(`${ok ? 'ok  ' : 'FAIL'} ${message}`); if (!ok) problems.push(message) }
  // Asked without a login. Whoever is over the limit gets no answer, and that must not count as "refused".
  const answers = async (nsid, params) => {
    try { await connect(config.dest, { headers: bypassHeaders(config) }).get(nsid, params, { raw: true }); return true } catch (error) { if (refused(error)) return false; throw error }
  }
  const document = await plcDocument(config.plcUrl, config.did)
  check(new URL(pdsEndpoint(document)).origin === config.dest, 'the identity points at the destination')
  check(await answers('com.atproto.repo.describeRepo', { repo: config.did }), 'the public repository answers on the destination (it holds no private records, so this only proves it is live)')
  const manifest = readManifest(config)
  check(manifest.did === config.did, 'the export belongs to this account')
  check(manifest.source === config.source, 'the export came from this source home')
  check(publicImported(config, manifest), 'the public repository of this export was imported (otherwise run create-account again)')
  const lacking = await dest.get('com.atproto.repo.listMissingBlobs', { limit: '100' })
  if (lacking.blobs.length) log(`note ${lacking.blobs.length} public file(s) are missing at the new home. Run create-account again: it moves those the old home still has`)
  const spaces = spacesOf(config, manifest)
  const missing = manifest.spaces.filter(item => !config.leave.includes(item.uri) && !spaces.some(space => space.uri === item.uri))
  check(missing.length === 0, `every exported Space is being verified${missing.length ? ` (not named on this run: ${missing.map(item => item.uri).join(', ')}; repeat --space)` : ''}`)
  checkAppLists(config, manifest.spaces)
  for (const space of spaces) await verifySpace(config, manifest, dest, space, { check, note: message => log(`note ${message}`), answers })
  markDone(config, 'verify', { problems: problems.length })
  return problems
}

/**
 * A record that is not as the export has it is either missing, which is a fault of the move, or was changed by the
 * account at the new home since the import, which is not. The home's own list of writes tells them apart.
 */
async function verifySpace(config, manifest, dest, space, { check, note, answers }) {
  const dir = exportedSpaceDir(config, space)
  const progress = loadState(config).spaces?.[spaceKey(space.uri)]
  const held = await heldSpace(config, dest, space)
  if (!held) {
    // An app writes changed intimate tags to a fresh Space and removes the old one.
    const newer = []
    if (space.type === INTIMATE_SPACE_TYPE && progress?.finished) {
      for await (const page of dest.pages('com.atproto.space.listSpaces', { spaceType: space.type })) newer.push(...page.spaces.filter(item => !manifest.spaces.some(({ uri }) => uri === item.space)))
    }
    if (newer.length) note(`${space.uri} was replaced at the new home since the import by newer intimate tags`)
    else check(false, `${space.uri} is on the new home${progress?.finished ? ' (it was imported, and deleted there since; if that was wanted, pass --leave-space for it)' : ' (run import-spaces)'}`)
    return
  }
  if (progress && !progress.finished) check(false, `the import of ${space.uri} is finished (run import-spaces again, it goes on where it stopped)`)
  const records = exportedRecords(dir)
  const blobs = readJson(path.join(dir, 'blobs.json'))
  const entry = manifest.spaces.find(item => item.uri === space.uri)
  // A profile Space without a profile is a failed export. Chats and the rest can be empty.
  if (records.size || space.type === DATING_SPACE_TYPE) check(records.size > 0, `${space.uri}: the export holds at least one record (a move of nothing is not verified)`)
  else note(`${space.uri} holds no records, at the old home as here`)
  const exported = readJson(path.join(dir, 'records.json'))
  check(entry !== undefined && Object.entries(entry.records).every(([name, count]) => exported[name]?.length === count) && entry.blobs === blobs.length,
    `${space.uri}: the export on disk matches what was read from the source`)

  const identical = {}
  const since = []
  for (const [key, record] of records) {
    const got = held.records.get(key)
    if (got && sameRecords(got.value, record.value)) identical[record.collection] = (identical[record.collection] ?? 0) + 1
    else if (held.touched.has(key) || progress?.kept?.includes(key)) since.push(key)
    else check(false, `${space.uri}: ${key} ${got ? 'differs from the export' : 'is missing at the new home'}, and nobody ${got ? 'changed' : 'deleted'} it there since the import`)
  }
  for (const [collection, count] of Object.entries(identical)) check(true, `${space.uri}: ${count} ${collection} record(s) are identical to the source`)
  const added = [...held.records.keys()].filter(key => !records.has(key))
  if (since.length || added.length) note(`${space.uri} was used at the new home since the import: ${since.length} record(s) changed or deleted, ${added.length} new. That is no fault of the move, and importing again would undo it`)

  // A file the account no longer uses at the new home is gone there with the record that used it.
  const used = new Set([...held.records.values()].flatMap(record => blobRefs(record.value)))
  for (const blob of blobs.filter(blob => used.has(blob.cid))) {
    const got = await dest.get('com.atproto.space.getBlob', { space: space.uri, repo: config.did, cid: blob.cid }, { raw: true, timeout: 120000 }).catch(error => { if (refused(error)) return null; throw error })
    check(got !== null && got.bytes.equals(fs.readFileSync(path.join(dir, 'blobs', blob.cid))), `blob ${blob.cid} is byte for byte identical`)
  }
  // A photo that a public record uses as well (an avatar, for example) is public.
  const open = new Set()
  if (used.size) for await (const page of dest.pages('com.atproto.sync.listBlobs', { did: config.did })) for (const cid of page.cids) open.add(cid)
  const sample = [...used].find(cid => !open.has(cid))
  if (sample) check(!await answers('com.atproto.sync.getBlob', { did: config.did, cid: sample }), 'an anonymous read of a private blob is refused')

  const expected = plannedPolicy(config, manifest, space)
  if (samePolicy(held.policy, expected)) check(true, `${space.uri} has the expected policy: ${readers(held.policy)}`)
  else if (progress?.policy && samePolicy(progress.policy, expected)) note(`the policy of ${space.uri} was changed at the new home since the import. It is now ${readers(held.policy)}; the import made it ${readers(expected)}`)
  else check(false, `${space.uri} has the expected policy (it is ${readers(held.policy)}, and this run expects ${readers(expected)})`)
}

/** Last, and only on request: switch the old account off once the destination is verified. */
export async function deactivateSource(config) {
  if (config.source === config.dest) throw new Error('The source and destination addresses must differ before deactivation')
  const state = loadState(config)
  if (!state.verify || state.verify.problems !== 0) throw new Error('Run verify first; the source is deactivated only after a clean verification')
  const source = await atSource(config)
  if ((await verify(config)).length) throw new Error('The destination no longer passes verification; the source was not deactivated')
  const manifest = readManifest(config)
  const changes = await sourceChanges(config, manifest, source)
  if (changes.length) throw new Error(`The old home holds what the new one never got (${changes.join('; ')}). The source was not deactivated. Run export again, then import-spaces and verify. A Space that is not needed any more can be left behind with --leave-space.`)
  await source.post('com.atproto.server.deactivateAccount', {})
  markDone(config, 'deactivate-source', {})
  config.log('deactivated the account on the source')
}

export const STEP_FUNCTIONS = {
  export: exportAccount,
  'create-account': createAccount,
  'switch-identity': switchIdentity,
  activate,
  'import-spaces': importSpaces,
}

/**
 * The steps of `run`. While the old home is there it is always read again, because the account may have been used at it.
 * Once the identity has moved, the rest needs only the export, so a home that is gone by then stops nothing.
 */
async function stepsToRun(config) {
  const steps = STEPS.slice(0, -1)
  const exported = (() => { try { return publicImported(config, readManifest(config)) } catch { return false } })()
  if (!exported || new URL(pdsEndpoint(await plcDocument(config.plcUrl, config.did))).origin !== config.dest) return steps
  try { await atSource(config) } catch (error) {
    if (!noAnswer(error)) throw error
    config.log(`${silence(config, error)}. The identity has moved already and the export is complete, so this goes on with activate`)
    return steps.slice(steps.indexOf('activate'))
  }
  return steps
}

/** Runs every step in order and stops at the first problem. It never deactivates the source. */
export async function runAll(config) {
  for (const name of await stepsToRun(config)) {
    config.log(`== ${name}`)
    await STEP_FUNCTIONS[name](config)
  }
  config.log('== verify')
  const problems = await verify(config)
  if (problems.length) throw new Error(`${problems.length} check(s) failed; the source account was not touched`)
}

function need(value, name) {
  if (!value) throw new Error(`Missing ${name}`)
  return value
}

/** What will happen. `found` is what the old home answered (prepare), when it was asked. */
export function plan(config, found) {
  return [
    `Account ${config.did}`,
    `  from ${config.source} to ${config.dest} (identity directory ${config.plcUrl})`,
    ...(found
      ? [...found.spaces.map(space => `  moves: ${describeSpace(space)}`), ...found.left.map(uri => `  stays behind: ${uri}`)]
      : [`  spaces: ${config.spacesNamed ? config.spaces.map(space => space.uri).join(', ') : `${config.spaces[0].uri}, and the chats and intimate tags the old home has`}`]),
    '1. export        read the public repository, each Space, its blobs and records from the source, and check that all of it can be imported',
    '2. create-account  make the same-DID account on the destination (deactivated) and import the public repository',
    '3. switch-identity sign one identity update with your recovery key so the DID points at the destination',
    '4. activate      activate the destination account (a Space cannot be created before this)',
    '5. import-spaces create each Space with its policy, import its private records, upload its blobs',
    '6. verify        compare everything on the destination with the export',
    'Then, only when you ask: deactivate-source.',
  ].join('\n')
}

/** The plan with what the old home really holds. Needs the source password; without it the plan says what it did not look at. */
export async function planMove(config) {
  if (!config.sourcePassword) return `${plan(config)}\nThe old home was not asked. With ODP_MIGRATE_SOURCE_PASSWORD set, plan lists the Spaces it holds and what would stop the move.`
  return plan(config, await prepare(config, await atSource(config)))
}
