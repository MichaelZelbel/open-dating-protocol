import { createHash } from 'node:crypto'
import http from 'node:http'
import { registerHooks } from 'node:module'
import { hostDid, stable } from './lib.mjs'

// Two small stand-in homes and an identity directory for migrate.test.mjs, so a whole move can be tested without
// Docker and without the packages. They answer as the pinned PDS does where it matters here: a stored policy gets
// `publishPolicy: false` and `publishMembers: false`, importRepo replaces the whole Space and clears its op log, a
// Space cannot be created twice or on a deactivated account, and the rate limits are the PDS's own numbers.
// demo/migration-lab.mjs proves the same against the real one.

// The tool loads three packages in the steps that read a meta archive or sign; the checks run without installing them.
const packages = {
  '@atproto/space': 'export const readSpaceMetaStar = async stream => { const parts = []; for await (const part of stream) parts.push(part); return JSON.parse(Buffer.concat(parts).toString()) }',
  '@atproto/crypto': "const kind = { import: async () => ({ did: () => 'did:key:zMine' }) }; export { kind as P256Keypair, kind as Secp256k1Keypair }",
  '@did-plc/lib': 'export class Client { constructor(url) { this.url = url } async getLastOp(did) { return (await fetch(`${this.url}/${did}/log/last`)).json() } async sendOperation(did, body) { await fetch(`${this.url}/${did}`, { method: "POST", body: JSON.stringify(body) }) } }\nexport const createUpdateOp = async (last, signer, edit) => edit(last)',
}
registerHooks({
  resolve: (specifier, context, next) => packages[specifier]
    ? { url: `data:text/javascript,${encodeURIComponent(packages[specifier])}`, shortCircuit: true }
    : next(specifier, context),
})

export const did = 'did:plc:abcdefghijklmnopqrstuvwx'
export const PASSWORDS = { source: 'old-password', dest: 'new-password' }
const MEMBERSPACE = 'com.atproto.memberspace.policy'

const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
function base32(bytes) {
  let bits = 0, value = 0, out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) { out += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5 }
    value &= 0xff
  }
  return bits ? out + alphabet[(value << (5 - bits)) & 31] : out
}
const cidOf = (codec, bytes) => `b${base32(Buffer.concat([Buffer.from([1, codec, 0x12, 0x20]), createHash('sha256').update(bytes).digest()]))}`
export const blobCid = bytes => cidOf(0x55, bytes)
const recordCid = value => cidOf(0x71, stable(value))
const blobsIn = value => [...JSON.stringify(value).matchAll(/"\$link":"([a-z2-7]+)"/g)].map(match => match[1])

function normalized(policy) {
  if (policy.$type === 'com.atproto.personalspace.policy') return { $type: policy.$type }
  if (policy.$type === 'com.atproto.managedspace.policy') return { $type: policy.$type, managingApp: policy.managingApp, publishPolicy: policy.publishPolicy ?? false }
  return {
    $type: MEMBERSPACE, publicRead: policy.publicRead ?? false, publicWrite: policy.publicWrite ?? false,
    ...(policy.allowedApps ? { allowedApps: policy.allowedApps } : {}),
    publishPolicy: policy.publishPolicy ?? false, publishMembers: policy.publishMembers ?? false,
  }
}

class Refusal extends Error {
  constructor(status, error, message = error, headers = {}) { super(message); Object.assign(this, { status, error, headers }) }
}

class Home {
  constructor(name, options = {}) {
    Object.assign(this, { name, options, account: null, spaces: new Map(), blobs: new Map(), requests: [], uploads: 0, points: 0, ticks: 0 })
    this.public = { rev: null, records: new Map() }
    this.limits = { uploads: 1000, points: 5000, blob: 16 * 1024 * 1024, bypassKey: undefined }
  }

  // ---- what an app or the member does at this home, outside the tool ----
  tick() { this.ticks += 1; return `3m${String(this.ticks).padStart(11, '0')}` }
  makeSpace(uri, policy, members = []) {
    if (this.spaces.has(uri)) throw new Refusal(400, 'SpaceAlreadyExists', 'Space already exists')
    this.spaces.set(uri, { policy: normalized(policy), records: new Map(), ops: [], rev: null, members })
  }
  apply(space, collection, rkey, value) {
    const key = `${collection}/${rkey}`
    const prev = space.records.get(key)?.cid ?? null
    if (value === undefined && !prev) return
    space.rev = this.tick()
    const cid = value === undefined ? null : recordCid(value)
    if (value === undefined) space.records.delete(key)
    else space.records.set(key, { collection, rkey, cid, value })
    space.ops.push({ rev: space.rev, collection, rkey, cid, prev })
  }
  put(uri, collection, rkey, value) { this.apply(this.spaces.get(uri), collection, rkey, value) }
  remove(uri, collection, rkey) { this.apply(this.spaces.get(uri), collection, rkey, undefined) }
  putPublic(key, value) { this.public.records.set(key, value); this.public.rev = this.tick() }
  addBlob(bytes, mime = 'image/png') {
    const cid = blobCid(bytes)
    this.blobs.set(cid, { bytes, mime })
    return { $type: 'blob', ref: { $link: cid }, mimeType: mime, size: bytes.length }
  }
  values(uri) { return Object.fromEntries([...this.spaces.get(uri).records].map(([key, record]) => [key, record.value])) }
  /** Whether an app that nobody signed in to gets the Space, as the PDS decides it (isAppAuthorized and authorizeRepo). */
  readableBy(uri, clientId) {
    const { policy } = this.spaces.get(uri)
    return policy.$type === MEMBERSPACE && policy.publicRead === true && (!policy.allowedApps || policy.allowedApps.includes(clientId))
  }

  // ---- the XRPC methods the tool calls ----
  spend(request, kind, amount) {
    if (this.limits.bypassKey && request.headers['x-ratelimit-bypass'] === this.limits.bypassKey) return
    if (this[kind] + amount > this.limits[kind]) throw new Refusal(429, 'RateLimitExceeded', 'Rate Limit Exceeded', { 'retry-after': '1800' })
    this[kind] += amount
  }
  // An alpha home writes and expects the old form of a Space address.
  shown(uri) { return this.options.alpha ? uri.replace(/^at:space\/([^/]+)\/(.+)$/, 'at://$1/space/$2') : uri }
  space(uri) {
    const form = this.options.alpha ? /^at:\/\/([^/]+)\/space\/(.+)$/ : /^at:space\/([^/]+)\/(.+)$/
    const match = form.exec(uri ?? '')
    if (!match) throw new Refusal(400, 'InvalidRequest', `Not a space uri: ${uri}`)
    const space = this.spaces.get(`at:space/${match[1]}/${match[2]}`)
    if (!space) throw new Refusal(400, 'SpaceNotFound', 'Space not found')
    return space
  }
  page(items, query, name, body) {
    const start = Number(query.cursor ?? 0), limit = Number(query.limit ?? 50)
    return { [name]: items.slice(start, start + limit).map(body), ...(start + limit < items.length ? { cursor: String(start + limit) } : {}) }
  }

  async answer(nsid, query, body, request) {
    if (nsid === 'com.atproto.server.createSession') {
      const input = JSON.parse(body)
      if (!this.account || input.password !== this.account.password) throw new Refusal(401, 'AuthenticationRequired', 'Invalid identifier or password')
      return { did, accessJwt: `session-${this.name}` }
    }
    if (nsid === 'com.atproto.server.createAccount') {
      if (this.account) throw new Refusal(400, 'InvalidRequest', 'Account already exists')
      const input = JSON.parse(body)
      this.account = { password: input.password, active: false }
      return { did, handle: input.handle, accessJwt: `session-${this.name}` }
    }
    if (nsid === 'com.atproto.server.describeServer') return { did: hostDid(this.origin), blobUploadLimit: this.limits.blob }
    if (nsid === 'com.atproto.repo.describeRepo') { if (!this.account?.active) throw new Refusal(400, 'RepoDeactivated'); return { did } }
    if (nsid === 'com.atproto.sync.getBlob' && !this.publicBlobs().includes(query.cid)) throw new Refusal(400, 'BlobNotFound')
    if (request.headers.authorization !== `Bearer session-${this.name}`) throw new Refusal(401, 'AuthMissing')
    if (this.options.missing?.includes(nsid)) throw new Refusal(501, 'MethodNotImplemented', 'Method Not Implemented')
    const active = () => { if (!this.account.active) throw new Refusal(401, 'AccountDeactivated', 'Account is deactivated') }
    const uri = nsid.startsWith('com.atproto.space.') || nsid.startsWith('com.atproto.memberspace.') ? query.space : undefined
    switch (nsid) {
      case 'com.atproto.server.getServiceAuth': return { token: 'service-auth' }
      case 'com.atproto.server.activateAccount': this.account.active = true; return undefined
      case 'com.atproto.server.deactivateAccount': this.account.active = false; return undefined
      case 'com.atproto.server.checkAccountStatus': return { activated: this.account.active, indexedRecords: this.public.records.size }
      case 'com.atproto.identity.getRecommendedDidCredentials': return {
        rotationKeys: [`did:key:z${this.name}Rotation`], alsoKnownAs: [`at://river.${this.name}.test`],
        verificationMethods: { atproto: `did:key:z${this.name}`, atproto_kem: `did:key:z${this.name}Kem` },
        services: { atproto_pds: { type: 'AtprotoPersonalDataServer', endpoint: this.origin } },
      }
      case 'com.atproto.sync.getRepo': return Buffer.from(JSON.stringify([...this.public.records]))
      case 'com.atproto.sync.getLatestCommit': return { cid: 'bafyreipublic', rev: this.public.rev }
      case 'com.atproto.sync.getBlob': return this.blob(query.cid)
      case 'com.atproto.sync.listBlobs': return { cids: this.publicBlobs() }
      case 'com.atproto.repo.importRepo': this.public = { rev: this.tick(), records: new Map(JSON.parse(body)) }; return undefined
      case 'com.atproto.repo.listMissingBlobs': return { blobs: this.publicBlobs().filter(cid => !this.blobs.has(cid)).map(cid => ({ cid, recordUri: 'at://public' })) }
      case 'com.atproto.repo.uploadBlob': {
        if (body.length > this.limits.blob) throw new Refusal(413, 'PayloadTooLarge', 'request entity too large')
        this.spend(request, 'uploads', 1)
        const mime = request.headers['content-type']
        return { blob: this.addBlob(body, mime) }
      }
      case 'com.atproto.space.listSpaces': return this.page([...this.spaces].sort(([a], [b]) => a < b ? -1 : 1), query, 'spaces', ([space, state]) => ({ space: this.shown(space), ...(state.rev ? { repoRev: state.rev } : {}) }))
      case 'com.atproto.space.createSpace': {
        active()
        const input = JSON.parse(body)
        const space = `at:space/${did}/${input.spaceType}/${input.skey}`
        this.makeSpace(space, input.policy)
        return { space }
      }
      case 'com.atproto.space.getSpace': return { space: uri, policy: this.space(uri).policy }
      case 'com.atproto.space.exportSpaceMeta': { const space = this.space(uri); return Buffer.from(JSON.stringify({ policyState: space.members, writers: space.rev ? [{ did }] : [] })) }
      case 'com.atproto.memberspace.listMembers': {
        const space = this.space(uri)
        if (space.policy.$type !== MEMBERSPACE) throw new Refusal(400, 'PolicyMismatch')
        return this.page(space.members, query, 'members', member => member)
      }
      case 'com.atproto.space.getLatestCommit': { const { rev } = this.space(uri); if (!rev) throw new Refusal(400, 'RepoNotFound'); return { commit: { rev } } }
      case 'com.atproto.space.getRepo': {
        const space = this.space(uri)
        if (!space.rev) throw new Refusal(400, 'RepoNotFound', `Could not find repo for space: ${uri}`)
        return Buffer.from(JSON.stringify({ space: uri, records: [...space.records] }))
      }
      case 'com.atproto.space.importRepo': {
        const archive = JSON.parse(body)
        const space = this.space(archive.space)
        space.records = new Map(archive.records)
        space.rev = this.tick()
        space.ops = []
        return undefined
      }
      case 'com.atproto.space.listRecords': return this.page([...this.space(uri).records.values()].filter(record => !query.collection || record.collection === query.collection), query, 'records', record => record)
      case 'com.atproto.space.listRepoOps': {
        const space = this.space(uri)
        if (!space.rev) throw new Refusal(400, 'RepoNotFound')
        return { ...this.page(space.ops.filter(op => !query.since || op.rev > query.since), query, 'ops', op => op), commit: { rev: space.rev } }
      }
      case 'com.atproto.space.getRecord': {
        const record = this.space(uri).records.get(`${query.collection}/${query.rkey}`)
        if (!record) throw new Refusal(400, 'RecordNotFound', 'Record not found')
        return record
      }
      case 'com.atproto.space.listBlobs': return this.page([...new Set([...this.space(uri).records.values()].flatMap(record => blobsIn(record.value)))].sort(), query, 'cids', cid => cid)
      case 'com.atproto.space.getBlob': {
        if (![...this.space(uri).records.values()].some(record => blobsIn(record.value).includes(query.cid))) throw new Refusal(400, 'BlobNotFound', 'Blob not found')
        return this.blob(query.cid)
      }
      case 'com.atproto.space.putRecord': {
        active()
        this.spend(request, 'points', 2)
        const input = JSON.parse(body)
        this.apply(this.space(input.space), input.collection, input.rkey, input.record)
        return { cid: recordCid(input.record) }
      }
      case 'com.atproto.space.deleteRecord': {
        active()
        this.spend(request, 'points', 1)
        const input = JSON.parse(body)
        this.apply(this.space(input.space), input.collection, input.rkey, undefined)
        return {}
      }
      default: throw new Refusal(501, 'MethodNotImplemented', nsid)
    }
  }
  publicBlobs() { return [...this.public.records.values()].flatMap(blobsIn) }
  blob(cid) {
    const blob = this.blobs.get(cid)
    if (!blob) throw new Refusal(400, 'BlobNotFound', 'Blob not found')
    return blob
  }
}

async function listen(handler) {
  const server = http.createServer(async (request, response) => {
    const parts = []
    for await (const part of request) parts.push(part)
    try {
      const answer = await handler(request, Buffer.concat(parts))
      if (answer?.bytes) response.writeHead(answer.status ?? 200, { 'content-type': answer.mime }).end(answer.bytes)
      else if (Buffer.isBuffer(answer)) response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(answer)
      else response.writeHead(200, { 'content-type': 'application/json' }).end(answer === undefined ? '' : JSON.stringify(answer))
    } catch (error) {
      response.writeHead(error.status ?? 500, { 'content-type': 'application/json', ...error.headers }).end(JSON.stringify({ error: error.error ?? 'InternalServerError', message: error.message }))
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { server, origin: `http://127.0.0.1:${server.address().port}` }
}

async function startHome(name, options) {
  const home = new Home(name, options)
  const { server, origin } = await listen((request, body) => {
    const url = new URL(request.url, 'http://home')
    const nsid = url.pathname.replace('/xrpc/', '')
    home.requests.push({ nsid, headers: request.headers })
    home.beforeRequest?.(nsid)
    // What answers in the place of a home that is not there any more: { status, bytes, mime }.
    if (home.front) return home.front
    return home.answer(nsid, Object.fromEntries(url.searchParams), body, request)
  })
  return Object.assign(home, { server, origin })
}

/** A source home with an active account, an empty destination home, and the identity directory that names the source. */
export async function startWorld({ source: sourceOptions } = {}) {
  const source = await startHome('source', sourceOptions)
  const dest = await startHome('dest')
  source.account = { password: PASSWORDS.source, active: true }
  source.putPublic('app.example.thing/1', { text: 'public' })
  const identity = {
    rotationKeys: ['did:key:zMine', 'did:key:zsourceRotation'], alsoKnownAs: ['at://river.source.test'],
    verificationMethods: { atproto: 'did:key:zsource', atproto_kem: 'did:key:zsourceKem' },
    services: { atproto_pds: { type: 'AtprotoPersonalDataServer', endpoint: source.origin } },
  }
  const plc = await listen((request, body) => {
    if (request.method === 'POST') { Object.assign(identity, JSON.parse(body)); return {} }
    if (request.url.endsWith('/log/last')) return identity
    return {
      id: did, alsoKnownAs: identity.alsoKnownAs,
      verificationMethod: Object.entries(identity.verificationMethods).map(([id, key]) => ({ id: `${did}#${id}`, publicKeyMultibase: key.replace('did:key:', '') })),
      service: Object.entries(identity.services).map(([id, service]) => ({ id: `#${id}`, type: service.type, serviceEndpoint: service.endpoint })),
    }
  })
  return {
    source, dest, plcUrl: plc.origin,
    identity, homeNow: () => identity.services.atproto_pds.endpoint,
    close: () => Promise.all([source, dest, plc].map(({ server }) => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))),
  }
}
