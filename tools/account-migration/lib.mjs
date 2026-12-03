import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { pdsEndpoint, plcDocument, signerFromHex, updatePlc } from './plc.mjs'

export const DATING_SPACE_TYPE = 'com.opendatingprotocol.datingSpace'
export const DEFAULT_COLLECTIONS = ['com.opendatingprotocol.profile', 'com.opendatingprotocol.listing']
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

/**
 * The Space policy on the destination. A policy names apps by their client-metadata address, and that
 * address is different on the new home. The operator must say what replaces it; a policy that names
 * apps is never copied unchanged by accident.
 */
export function destinationPolicy(sourcePolicy, allowedApps, keepAllowedApps = false) {
  const policy = { ...sourcePolicy }
  // The new home answers at the address of the old one (a move onto the same hostname), so the apps' addresses stay valid.
  if (keepAllowedApps) return policy
  const had = Array.isArray(sourcePolicy?.allowedApps) && sourcePolicy.allowedApps.length > 0
  if (allowedApps === undefined) {
    if (had) throw new Error('The Space policy names allowed apps. Say which apps the new home admits with --allowed-app (repeat it), or --allowed-app none.')
    return policy
  }
  policy.allowedApps = allowedApps
  // An empty app list with public reads on would let any app read the Space (spec/PROTOCOL.md): never write that.
  if (allowedApps.length === 0) policy.publicRead = false
  return policy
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
  if (!response.ok) {
    const text = bytes.toString('utf8')
    let parsed
    try { parsed = JSON.parse(text) } catch { parsed = { message: text.slice(0, 300) } }
    throw new HttpError(response.status, `${new URL(url).pathname}: HTTP ${response.status} ${parsed.error ?? ''} ${parsed.message ?? ''}`.trim(), parsed)
  }
  if (raw) return { bytes, headers: response.headers }
  const text = bytes.toString('utf8')
  return text ? JSON.parse(text) : undefined
}

const xrpc = (home, nsid, params) => `${home}/xrpc/${nsid}${params ? `?${new URLSearchParams(params)}` : ''}`
export const xrpcGet = (home, nsid, params, options) => request(xrpc(home, nsid, params), options)
export const xrpcPost = (home, nsid, body, options) => request(xrpc(home, nsid), { body: body ?? {}, ...options })

async function session(home, identifier, password) {
  const created = await xrpcPost(home, 'com.atproto.server.createSession', { identifier, password })
  return created.accessJwt
}

/** Pages through a list endpoint that answers with a cursor. */
async function* pages(home, nsid, params, token) {
  let cursor
  do {
    const page = await xrpcGet(home, nsid, { ...params, limit: '100', ...(cursor ? { cursor } : {}) }, { token })
    yield page
    if (page.cursor && page.cursor === cursor) throw new Error(`${nsid} returned the same cursor twice`)
    cursor = page.cursor
  } while (cursor)
}

// ---- configuration ------------------------------------------------------------------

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
  const spaces = (options.space?.length ? options.space : [spaceUri(did, 'profile')]).map(uri => parseSpaceUri(uri, did))
  let allowedApps
  if (options.allowedApp?.length) allowedApps = options.allowedApp.length === 1 && options.allowedApp[0] === 'none' ? [] : options.allowedApp
  if (options.keepAllowedApps && allowedApps !== undefined) throw new Error('--keep-allowed-apps and --allowed-app exclude each other')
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
    collections: options.collection?.length ? options.collection : DEFAULT_COLLECTIONS,
    allowedApps,
    acceptStateLoss: Boolean(options.acceptStateLoss),
    sourceAlpha: Boolean(options.sourceAlpha),
    acceptAlphaContent: Boolean(options.acceptAlphaContent),
    convertAlphaContent: Boolean(options.convertAlphaContent),
    keepRotationKeys: options.keepRotationKey ?? [],
    keepAllowedApps: Boolean(options.keepAllowedApps),
    allowEmptySpace: Boolean(options.allowEmptySpace),
    readmitMembers: Boolean(options.readmitMembers),
    serviceAuthTtl: options.serviceAuthTtl ? Number(options.serviceAuthTtl) : undefined,
    recoveryKeyType: options.recoveryKeyType ?? 'k256',
    sourceIdentifier: env.ODP_MIGRATE_SOURCE_IDENTIFIER || did,
    sourcePassword: env.ODP_MIGRATE_SOURCE_PASSWORD,
    destPassword: env.ODP_MIGRATE_DEST_PASSWORD,
    inviteCode: env.ODP_MIGRATE_INVITE_CODE,
    recoveryKeyHex: env.ODP_MIGRATE_RECOVERY_KEY,
    log: options.log ?? (message => console.log(message)),
  }
}

function loadState(config) {
  try { return JSON.parse(fs.readFileSync(config.statePath, 'utf8')) } catch { return {} }
}
function markDone(config, step, detail) {
  const state = loadState(config)
  state[step] = { at: new Date().toISOString(), ...detail }
  fs.mkdirSync(path.dirname(config.statePath), { recursive: true, mode: 0o700 })
  fs.writeFileSync(config.statePath, JSON.stringify(state, null, 2), { mode: 0o600 })
}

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
const readManifest = file => { const manifest = readJson(file); return { ...manifest, spaces: manifest.spaces.map(withBetaUri) } }
const readRecords = file => Object.fromEntries(Object.entries(readJson(file)).map(([collection, list]) => [collection, list.map(withBetaUri)]))
const rkeyOf = record => record.rkey ?? record.uri.split('/').pop()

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
async function refuseUnmovableAlphaMembers(config, space, token) {
  const members = []
  for await (const page of pages(config.source, 'com.atproto.memberspace.listMembers', { space: sourceSpace(config, space) }, token)) members.push(...page.members)
  if (members.length && !config.acceptStateLoss) {
    throw new Error(`${space.uri} has ${members.length} member(s) (a member list). This tool cannot move it, and the readers it admits would lose access. Re-admit them on the new home yourself (--readmit-members does it from the list the export keeps) and pass --accept-state-loss to continue.`)
  }
  return members
}

/**
 * Only each record's own address is converted. A record whose content points at a Space in the alpha form
 * (a listing's profile field, for example) would arrive on the beta with an address that no longer resolves,
 * and changing the content would change the record, so stop rather than migrate it silently.
 */
export function refuseAlphaAddressesInContent(records, config, space) {
  if (!config.sourceAlpha || config.acceptAlphaContent) return
  const alphaInside = /at:\/\/did:[a-z]+:[^/\s"]+\/space\//
  const found = Object.values(records).flat().filter(record => alphaInside.test(JSON.stringify(record.value ?? record)))
  if (found.length) {
    throw new Error(`${found.length} record(s) in ${space.uri} hold a Spaces alpha address inside their content that this tool will not rewrite (it rewrites only a value that is exactly an address, and only with --convert-alpha-content). Pass --convert-alpha-content to rewrite the exact-address values, or --accept-alpha-content to migrate them as they are and repair the addresses afterwards.`)
  }
}

/** 1. Read everything from the source home while the account is still active there. */
export async function exportAccount(config) {
  const { log } = config
  const token = await session(config.source, config.sourceIdentifier, need(config.sourcePassword, 'ODP_MIGRATE_SOURCE_PASSWORD'))
  fs.mkdirSync(config.exportDir, { recursive: true, mode: 0o700 })
  const car = await xrpcGet(config.source, 'com.atproto.sync.getRepo', { did: config.did }, { token, raw: true, timeout: 120000 })
  write(path.join(config.exportDir, 'repo.car'), car.bytes)
  log(`exported the public repository (${car.bytes.length} bytes)`)
  // The account's own handle and email, so the destination account is created exactly like it.
  const session_ = await xrpcGet(config.source, 'com.atproto.server.getSession', undefined, { token })
  if (session_.did !== config.did) throw new Error('The login belongs to another account than --did')
  write(path.join(config.exportDir, 'account.json'), JSON.stringify({ did: session_.did, handle: session_.handle, email: session_.email }))
  if (config.serviceAuthTtl) {
    // A destination on the same address as the source cannot be asked while the source is switched off, so
    // the permission to create the account there is asked for now, while the source still answers.
    const exp = Math.floor(Date.now() / 1000) + config.serviceAuthTtl
    const auth = await xrpcGet(config.source, 'com.atproto.server.getServiceAuth', { aud: hostDid(config.dest), lxm: 'com.atproto.server.createAccount', exp: String(exp) }, { token })
    write(path.join(config.exportDir, 'service-auth.json'), JSON.stringify({ aud: hostDid(config.dest), lxm: 'com.atproto.server.createAccount', exp, token: auth.token }))
    log(`saved a permission to create the account on ${hostDid(config.dest)}, valid until ${new Date(exp * 1000).toISOString()}`)
  }
  const manifest = { did: config.did, source: config.source, spaces: [] }
  for (const space of config.spaces) {
    const dir = spaceDir(config, space)
    if (config.sourceAlpha) {
      // No archive: the beta cannot import the alpha's, so the records themselves are read and written (see importSpaces).
      const members = await refuseUnmovableAlphaMembers(config, space, token)
      // Kept so the readers can be admitted again on the new home (--readmit-members at import-spaces).
      write(path.join(dir, 'members.json'), JSON.stringify(members, null, 1))
    } else {
      const star = await xrpcGet(config.source, 'com.atproto.space.getRepo', { space: sourceSpace(config, space), repo: config.did }, { token, raw: true, timeout: 120000 })
      write(path.join(dir, 'space.star'), star.bytes)
      const meta = await xrpcGet(config.source, 'com.atproto.space.exportSpaceMeta', { space: sourceSpace(config, space) }, { token, raw: true })
      write(path.join(dir, 'meta.star'), meta.bytes)
      await refuseUnmovableSpaceState(meta.bytes, config, space)
    }
    const info = withBetaUri(await xrpcGet(config.source, 'com.atproto.space.getSpace', { space: sourceSpace(config, space) }, { token }))
    write(path.join(dir, 'policy.json'), JSON.stringify(info))
    const blobs = []
    for await (const page of pages(config.source, 'com.atproto.space.listBlobs', { space: sourceSpace(config, space), repo: config.did }, token)) {
      for (const cid of page.cids) {
        // The source is another party's server: a blob name is used as a file name, so it must be a plain CID.
        if (typeof cid !== 'string' || !/^b[a-z2-7]{20,120}$/.test(cid)) throw new Error('The source listed a blob with an invalid identifier; refusing to continue')
        const blob = await xrpcGet(config.source, 'com.atproto.space.getBlob', { space: sourceSpace(config, space), repo: config.did, cid }, { token, raw: true, timeout: 120000 })
        write(path.join(dir, 'blobs', cid), blob.bytes)
        blobs.push({ cid, mime: blob.headers.get('content-type') ?? 'application/octet-stream', size: blob.bytes.length })
      }
    }
    write(path.join(dir, 'blobs.json'), JSON.stringify(blobs, null, 1))
    const records = {}
    for (const collection of config.collections) records[collection] = []
    if (config.sourceAlpha) {
      // Without an archive, every record of the Space is read, whatever its collection (--collection only adds names that must be present).
      for await (const page of pages(config.source, 'com.atproto.space.listRecords', { space: sourceSpace(config, space), repo: config.did }, token)) {
        for (const record of page.records) {
          if (typeof record.collection !== 'string' || !/^[A-Za-z0-9.-]+$/.test(record.collection)) throw new Error('The source listed a record with an invalid collection name; refusing to continue')
          const value = config.convertAlphaContent ? convertAlphaContent(record.value) : record.value
          ;(records[record.collection] ??= []).push({ ...withBetaUri(record), value })
        }
      }
    } else {
      for (const collection of config.collections) {
        for await (const page of pages(config.source, 'com.atproto.space.listRecords', { space: sourceSpace(config, space), repo: config.did, collection }, token)) {
          records[collection].push(...page.records.map(withBetaUri))
        }
      }
    }
    refuseAlphaAddressesInContent(records, config, space)
    write(path.join(dir, 'records.json'), JSON.stringify(records, null, 1))
    const counts = Object.entries(records).map(([name, list]) => `${list.length} ${name.split('.').pop()}`).join(', ')
    log(`exported ${space.uri}: ${counts}, ${blobs.length} blob(s)`)
    manifest.spaces.push({ ...space, dir: spaceKey(space.uri), archive: config.sourceAlpha ? 'records' : 'star', blobs: blobs.length, records: Object.fromEntries(Object.entries(records).map(([name, list]) => [name, list.length])) })
  }
  write(path.join(config.exportDir, 'manifest.json'), JSON.stringify(manifest, null, 1))
  markDone(config, 'export', { spaces: manifest.spaces.length })
}

/** 2. Create the same-DID account on the destination (it starts deactivated) and load the public repo. */
/** The permission saved by export (--service-auth-ttl), when it is still valid for this destination. */
function savedServiceAuth(config) {
  const file = path.join(config.exportDir, 'service-auth.json')
  if (!fs.existsSync(file)) return undefined
  const saved = readJson(file)
  if (saved.aud !== hostDid(config.dest) || saved.lxm !== 'com.atproto.server.createAccount') throw new Error('The saved permission is for another destination; export again')
  if (saved.exp * 1000 < Date.now() + 5000) throw new Error('The saved permission to create the account has expired; it must be asked for again while the source is running (export with --service-auth-ttl)')
  return saved.token
}

export async function createAccount(config) {
  const { log } = config
  const state = loadState(config)
  let destToken
  const known = fs.existsSync(path.join(config.exportDir, 'account.json')) ? readJson(path.join(config.exportDir, 'account.json')) : {}
  if (!state['create-account']) {
    let serviceToken = savedServiceAuth(config)
    if (!serviceToken) {
      const token = await session(config.source, config.sourceIdentifier, need(config.sourcePassword, 'ODP_MIGRATE_SOURCE_PASSWORD'))
      serviceToken = (await xrpcGet(config.source, 'com.atproto.server.getServiceAuth', { aud: hostDid(config.dest), lxm: 'com.atproto.server.createAccount' }, { token })).token
    }
    const auth = { token: serviceToken }
    try {
      const created = await xrpcPost(config.dest, 'com.atproto.server.createAccount', {
        did: config.did, handle: need(config.handle ?? known.handle, '--handle'), email: need(config.email ?? known.email, '--email'),
        password: need(config.destPassword, 'ODP_MIGRATE_DEST_PASSWORD'), inviteCode: need(config.inviteCode, 'ODP_MIGRATE_INVITE_CODE'),
      }, { token: auth.token })
      destToken = created.accessJwt
      markDone(config, 'create-account', { handle: created.handle })
      log(`created the account on ${config.dest} as ${created.handle} (deactivated)`)
    } catch (error) {
      // A repeat after a lost progress record: the account is already there, carry on from it.
      if (!(error instanceof HttpError) || !/already|exist|taken/i.test(error.message)) throw error
      destToken = await session(config.dest, config.did, need(config.destPassword, 'ODP_MIGRATE_DEST_PASSWORD'))
      markDone(config, 'create-account', { resumed: true })
      log('the account already exists on the destination; continuing with it')
    }
  } else {
    destToken = await session(config.dest, config.did, need(config.destPassword, 'ODP_MIGRATE_DEST_PASSWORD'))
  }
  if (!loadState(config)['import-repo']) {
    await request(xrpc(config.dest, 'com.atproto.repo.importRepo'), {
      method: 'POST', token: destToken, headers: { 'content-type': CAR },
      body: fs.readFileSync(path.join(config.exportDir, 'repo.car')), timeout: 120000,
    })
    markDone(config, 'import-repo', {})
    log('imported the public repository')
  }
}

/**
 * 3. Point the identity at the destination, signed with the person's own recovery key. The destination's
 * recommended signing and key-agreement keys replace the source's, and the recovery key stays first in the
 * rotation list. Nothing is sent when the identity already points at the destination.
 */
export async function switchIdentity(config) {
  const { log } = config
  const signer = await signerFromHex(need(config.recoveryKeyHex, 'ODP_MIGRATE_RECOVERY_KEY'), config.recoveryKeyType)
  const destToken = await session(config.dest, config.did, need(config.destPassword, 'ODP_MIGRATE_DEST_PASSWORD'))
  const recommended = await xrpcGet(config.dest, 'com.atproto.identity.getRecommendedDidCredentials', undefined, { token: destToken })
  const current = await plcDocument(config.plcUrl, config.did)
  // On the same hostname (a move from the alpha to the beta in place) the address never changes, so the keys decide.
  const keyOf = (document, method) => document.verificationMethod?.find(item => item.id.endsWith(`#${method}`))?.publicKeyMultibase
  const alreadyThere = new URL(pdsEndpoint(current)).origin === config.dest &&
    ['atproto', 'atproto_kem'].every(method => !recommended.verificationMethods[method] || keyOf(current, method) === recommended.verificationMethods[method].replace(/^did:key:/, ''))
  if (alreadyThere) {
    log('the identity already points at the destination and holds its keys')
  } else {
    const recoveryDid = signer.did()
    await updatePlc(config.plcUrl, config.did, signer, data => {
      if (!data.rotationKeys.includes(recoveryDid)) throw new Error('The recovery key is not a rotation key of this identity')
      // What the identity said before this change, so rollback-identity can put it back (only written once, never overwritten by a repeat).
      const beforeFile = path.join(config.exportDir, 'plc-before.json')
      if (!fs.existsSync(beforeFile)) {
        write(beforeFile, JSON.stringify({ did: config.did, at: new Date().toISOString(), rotationKeys: data.rotationKeys, verificationMethods: data.verificationMethods, alsoKnownAs: data.alsoKnownAs, services: data.services }, null, 1))
      }
      const names = recommended.alsoKnownAs ?? []
      if (!names.length || names.some(name => !/^at:\/\/[a-z0-9.-]+$/i.test(name) || /\.invalid$/i.test(name))) {
        throw new Error(`The destination recommends no usable handle (${JSON.stringify(names)}); fix the handle on the destination first`)
      }
      const keptKeys = config.keepRotationKeys ?? []
      const droppedKeys = data.rotationKeys.filter(key => key !== recoveryDid && !recommended.rotationKeys.includes(key) && !keptKeys.includes(key))
      if (droppedKeys.length) log(`replacing: rotation key(s) ${droppedKeys.join(', ')} are not carried over (the old home's key must go; keep another party's key such as a standby home's with --keep-rotation-key)`)
      const droppedNames = (data.alsoKnownAs ?? []).filter(name => !names.includes(name))
      const droppedServices = Object.keys(data.services ?? {}).filter(id => !(id in recommended.services))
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
    const want = recommended.verificationMethods[method]
    if (want && after.verificationMethod?.find(item => item.id.endsWith(`#${method}`))?.publicKeyMultibase !== want.replace(/^did:key:/, '')) {
      throw new Error(`The identity's ${method} key is not the destination's`)
    }
  }
  log(`identity now served by ${config.dest}, ${(after.alsoKnownAs ?? []).join(' ')}`)
  markDone(config, 'switch-identity', {})
}

/**
 * Put the identity back as it was before switch-identity, signed with the same recovery key. Only for a move that is
 * called off after the identity changed: the old home must still hold the data and signing keys it had.
 */
export async function rollbackIdentity(config) {
  const before = readJson(path.join(config.exportDir, 'plc-before.json'))
  if (before.did !== config.did) throw new Error('plc-before.json belongs to another account')
  const signer = await signerFromHex(need(config.recoveryKeyHex, 'ODP_MIGRATE_RECOVERY_KEY'), config.recoveryKeyType)
  const recoveryDid = signer.did()
  await updatePlc(config.plcUrl, config.did, signer, data => {
    if (!data.rotationKeys.includes(recoveryDid)) throw new Error('The recovery key is not a rotation key of this identity')
    return { ...data, rotationKeys: before.rotationKeys, verificationMethods: before.verificationMethods, alsoKnownAs: before.alsoKnownAs, services: before.services }
  })
  const after = await plcDocument(config.plcUrl, config.did)
  const restored = after.verificationMethod?.find(item => item.id.endsWith('#atproto'))?.publicKeyMultibase === before.verificationMethods.atproto.replace(/^did:key:/, '')
  if (!restored) throw new Error('The identity does not show the old signing key after the rollback')
  config.log(`identity restored to what it said before the move (${(after.alsoKnownAs ?? []).join(' ')}, ${pdsEndpoint(after)})`)
  markDone(config, 'rollback-identity', {})
}

/** 4. Activate. The destination refuses to create a Space on a deactivated account, so this comes before the Spaces. */
export async function activate(config) {
  const destToken = await session(config.dest, config.did, need(config.destPassword, 'ODP_MIGRATE_DEST_PASSWORD'))
  await request(xrpc(config.dest, 'com.atproto.server.activateAccount'), { method: 'POST', token: destToken })
  config.log('activated the account on the destination')
  markDone(config, 'activate', {})
}

/** Admit the members the export kept (members.json, from an alpha source) on the destination Space, again. Repeating it changes nothing. */
async function readmitSpaceMembers(config, space, destToken) {
  const file = path.join(exportedSpaceDir(config, space), 'members.json')
  if (!fs.existsSync(file)) return 0
  const members = readJson(file)
  if (members.length) {
    await xrpcPost(config.dest, 'com.atproto.memberspace.putMembers', {
      space: space.uri, members: members.map(member => ({ $type: 'com.atproto.memberspace.defs#member', did: member.did, read: member.read, write: member.write })),
    }, { token: destToken })
    config.log(`admitted ${members.length} member(s) of ${space.uri} again`)
  }
  return members.length
}

/** Run after every account has moved: the members are accounts of the destination too, which may not exist while an earlier account moves. */
export async function readmitMembers(config) {
  const destToken = await session(config.dest, config.did, need(config.destPassword, 'ODP_MIGRATE_DEST_PASSWORD'))
  for (const space of config.spaces) await readmitSpaceMembers(config, space, destToken)
  markDone(config, 'readmit-members', {})
}

/** 5. Create each Space with its policy, import its private data, then upload the blobs (after the import, or garbage collection can remove them). */
export async function importSpaces(config) {
  const { log } = config
  const destToken = await session(config.dest, config.did, need(config.destPassword, 'ODP_MIGRATE_DEST_PASSWORD'))
  for (const space of config.spaces) {
    const dir = exportedSpaceDir(config, space)
    const exported = readJson(path.join(dir, 'policy.json'))
    // An export made earlier (or by an older tool) has not been through the export-time check.
    refuseAlphaAddressesInContent(readRecords(path.join(dir, 'records.json')), { ...config, sourceAlpha: true }, space)
    const policy = destinationPolicy(exported.policy, config.allowedApps, config.keepAllowedApps)
    try {
      await xrpcPost(config.dest, 'com.atproto.space.createSpace', { spaceType: space.type, skey: space.skey, policy }, { token: destToken })
      log(`created ${space.uri}`)
    } catch (error) {
      if (!(error instanceof HttpError) || !/exist|already/i.test(error.message)) throw error
      log(`${space.uri} already exists on the destination`)
    }
    if (config.readmitMembers) await readmitSpaceMembers(config, space, destToken)
    const uploadBlobs = async () => {
      for (const blob of readJson(path.join(dir, 'blobs.json'))) {
        const uploaded = await request(xrpc(config.dest, 'com.atproto.repo.uploadBlob'), {
          method: 'POST', token: destToken, headers: { 'content-type': blob.mime },
          body: fs.readFileSync(path.join(dir, 'blobs', blob.cid)), timeout: 120000,
        })
        if (uploaded.blob?.ref?.$link !== blob.cid) throw new Error(`Blob ${blob.cid} came back with a different identifier`)
      }
      log(`uploaded ${readJson(path.join(dir, 'blobs.json')).length} blob(s), every identifier matches`)
    }
    if (fs.existsSync(path.join(dir, 'space.star')) && !config.sourceAlpha) {
      // Beta to beta: the source's own archive goes in whole, then the blobs (the destination collects a blob nothing references).
      await request(xrpc(config.dest, 'com.atproto.space.importRepo'), {
        method: 'POST', token: destToken, headers: { 'content-type': STAR },
        body: fs.readFileSync(path.join(dir, 'space.star')), timeout: 120000,
      })
      log('imported the private records')
      await uploadBlobs()
    } else {
      // From the alpha: its archive cannot be imported, so every record is written one by one, each blob first.
      await uploadBlobs()
      let count = 0
      for (const [collection, list] of Object.entries(readRecords(path.join(dir, 'records.json')))) {
        for (const record of list) {
          await xrpcPost(config.dest, 'com.atproto.space.putRecord', {
            space: space.uri, repo: config.did, collection, rkey: rkeyOf(record), validate: false, record: record.value,
          }, { token: destToken })
          count += 1
        }
      }
      log(`wrote ${count} private record(s) one by one (the alpha's archive cannot be imported)`)
    }
  }
  markDone(config, 'import-spaces', {})
}

/** 6. Read everything back from the destination and compare it with the export. Returns the list of problems. */
export async function verify(config) {
  const { log } = config
  const destToken = await session(config.dest, config.did, need(config.destPassword, 'ODP_MIGRATE_DEST_PASSWORD'))
  const problems = []
  const check = (ok, message) => { log(`${ok ? 'ok  ' : 'FAIL'} ${message}`); if (!ok) problems.push(message) }
  const document = await plcDocument(config.plcUrl, config.did)
  check(new URL(pdsEndpoint(document)).origin === config.dest, 'the identity points at the destination')
  const repo = await fetch(xrpc(config.dest, 'com.atproto.repo.describeRepo', { repo: config.did }))
  check(repo.ok, 'the public repository answers on the destination (it holds no private records, so this only proves it is live)')
  const manifest = readManifest(path.join(config.exportDir, 'manifest.json'))
  check(manifest.did === config.did, 'the export belongs to this account')
  const missing = manifest.spaces.filter(item => !config.spaces.some(space => space.uri === item.uri))
  check(missing.length === 0, `every exported Space is being verified${missing.length ? ` (not named on this run: ${missing.map(item => item.uri).join(', ')}; repeat --space)` : ''}`)
  for (const space of config.spaces) {
    const dir = exportedSpaceDir(config, space)
    for (const [collection, list] of Object.entries(readRecords(path.join(dir, 'records.json')))) {
      for (const record of list) {
        const got = await xrpcGet(config.dest, 'com.atproto.space.getRecord', { space: space.uri, repo: config.did, collection, rkey: rkeyOf(record) }, { token: destToken }).catch(() => null)
        check(got !== null && sameRecords(got.value, record.value), `${collection}/${rkeyOf(record)} is identical to the source`)
      }
    }
    const blobs = readJson(path.join(dir, 'blobs.json'))
    const exportedRecords = readRecords(path.join(dir, 'records.json'))
    const total = Object.values(exportedRecords).reduce((sum, list) => sum + list.length, 0)
    const entry = manifest.spaces.find(item => item.uri === space.uri)
    check(total > 0 || config.allowEmptySpace, `${space.uri}: the export holds at least one record (a move of nothing is not verified; --allow-empty-space for a Space that is meant to hold none, such as an authority's member-only Space)`)
    check(entry !== undefined && Object.entries(entry.records).every(([name, count]) => exportedRecords[name]?.length === count) && entry.blobs === blobs.length,
      `${space.uri}: the export on disk matches what was read from the source`)
    for (const blob of blobs) {
      const got = await xrpcGet(config.dest, 'com.atproto.space.getBlob', { space: space.uri, repo: config.did, cid: blob.cid }, { token: destToken, raw: true }).catch(() => null)
      check(got !== null && got.bytes.equals(fs.readFileSync(path.join(dir, 'blobs', blob.cid))), `blob ${blob.cid} is byte for byte identical`)
    }
    if (blobs.length) {
      const anonymous = await fetch(xrpc(config.dest, 'com.atproto.sync.getBlob', { did: config.did, cid: blobs[0].cid }))
      check(!anonymous.ok, `an anonymous read of a private blob is refused (HTTP ${anonymous.status})`)
    }
    const exported = readJson(path.join(dir, 'policy.json')).policy
    const now = (await xrpcGet(config.dest, 'com.atproto.space.getSpace', { space: space.uri }, { token: destToken })).policy
    const expected = destinationPolicy(exported, config.allowedApps, config.keepAllowedApps)
    check(sameRecords(now, expected), `${space.uri} has the expected policy`)
  }
  markDone(config, 'verify', { problems: problems.length })
  return problems
}

/** Last, and only on request: switch the old account off once the destination is verified. */
export async function deactivateSource(config) {
  const state = loadState(config)
  if (!state.verify || state.verify.problems !== 0) throw new Error('Run verify first; the source is deactivated only after a clean verification')
  const token = await session(config.source, config.sourceIdentifier, need(config.sourcePassword, 'ODP_MIGRATE_SOURCE_PASSWORD'))
  await xrpcPost(config.source, 'com.atproto.server.deactivateAccount', {}, { token })
  markDone(config, 'deactivate-source', {})
  config.log('deactivated the account on the source')
}

export const STEP_FUNCTIONS = {
  'readmit-members': readmitMembers,
  'rollback-identity': rollbackIdentity,
  export: exportAccount,
  'create-account': createAccount,
  'switch-identity': switchIdentity,
  activate,
  'import-spaces': importSpaces,
}

/** Runs every step in order and stops at the first problem. It never deactivates the source. */
export async function runAll(config) {
  for (const name of STEPS.slice(0, -1)) {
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

export function plan(config) {
  return [
    `Account ${config.did}`,
    `  from ${config.source} to ${config.dest} (identity directory ${config.plcUrl})`,
    `  spaces: ${config.spaces.map(space => space.uri).join(', ')}`,
    '1. export        read the public repository, each Space, its blobs and records from the source',
    '2. create-account  make the same-DID account on the destination (deactivated) and import the public repository',
    '3. switch-identity sign one identity update with your recovery key so the DID points at the destination',
    '4. activate      activate the destination account (a Space cannot be created before this)',
    '5. import-spaces create each Space with its policy, import its private records, upload its blobs',
    '6. verify        compare everything on the destination with the export',
    'Then, only when you ask: deactivate-source.',
  ].join('\n')
}
