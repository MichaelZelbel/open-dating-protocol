import { createPrivateKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { P256Keypair } from '@atproto/crypto'
import { CLIENT_ATTESTATION_TYP, COMMIT_MAC_PROFILE, createSpaceSigHeaders, encapsulate, formatMacRequest, spaceHostAud, verifyCommitMac } from '@atproto/space'
import { HttpError, jfetch } from './common.mjs'

export const DATING_SPACE = 'com.opendatingprotocol.datingSpace'
export const ownerSpace = did => `at:space/${did}/${DATING_SPACE}/profile`
// The member's chats: a Space of their own, apart from the profile (see docs/STANDBY-HOME.md, "Chats").
export const CHAT_SPACE = 'com.opendatingprotocol.chatSpace'
export const chatSpace = did => `at:space/${did}/${CHAT_SPACE}/chats`
export const clientMetadataUrl = origin => `${origin}/v1/standby/client-metadata.json`
// A host may return fewer than `limit` items per page, so the page ceiling is generous; the item caps do the real bounding.
const MAX_PAGES = 200
export const MAX_CHAT_RECORDS = 50000
export const MAX_CHAT_PAGES = 2000
export const MAX_CHAT_BYTES = 192 * 1024 * 1024
const xrpc = (base, method, query = {}) => `${base}/xrpc/${method}?${new URLSearchParams(query)}`

export function newAttestationKey(kid) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return { kid, publicJwk: { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'ES256' }, privateJwk: privateKey.export({ format: 'jwk' }) }
}

export function clientMetadata(origin, name, publicJwk) {
  return {
    client_id: clientMetadataUrl(origin),
    client_name: name,
    client_uri: origin,
    redirect_uris: [`${origin}/v1/standby/oauth/callback`],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    scope: 'atproto',
    application_type: 'web',
    token_endpoint_auth_method: 'private_key_jwt',
    token_endpoint_auth_signing_alg: 'ES256',
    dpop_bound_access_tokens: true,
    jwks: { keys: [publicJwk] },
  }
}

// A short-lived signed statement that this client, named by its client-metadata URL,
// asks for the owner's Space. The owner's Space policy must list that URL.
export function attestation(key, clientId, ownerDid) {
  const now = Math.floor(Date.now() / 1000)
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const input = `${encode({ typ: CLIENT_ATTESTATION_TYP, alg: 'ES256', kid: key.kid })}.${
    encode({ iss: clientId, sub: clientId, aud: spaceHostAud(ownerDid), iat: now, exp: now + 60, jti: randomUUID() })}`
  const signature = sign('sha256', Buffer.from(input), { key: createPrivateKey({ key: key.privateJwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' })
  return `${input}.${signature.toString('base64url')}`
}

// Account for the exact size of the stored JSON array before retaining each page.
export async function readSpaceRecords(fetchPage, max, { maxBytes, maxPages = MAX_PAGES }) {
  const records = []
  const cursors = new Set()
  let bytes = 2
  let cursor
  for (let pages = 1; ; pages += 1) {
    const page = await fetchPage(cursor)
    if (!Array.isArray(page?.records)) throw new HttpError(502, 'The home returned an invalid record page')
    if (records.length + page.records.length > max) throw new HttpError(413, `The Space holds more than ${max} records`)
    for (const item of page.records) {
      if (typeof item?.collection !== 'string' || typeof item?.rkey !== 'string' || item.value === undefined) {
        throw new HttpError(502, 'The home returned an invalid Space record')
      }
      const { collection, rkey, value } = item
      const record = { collection, rkey, value }
      bytes += Buffer.byteLength(JSON.stringify(record)) + Number(records.length > 0)
      if (bytes > maxBytes) throw new HttpError(413, 'The Space records exceed the standby size limit')
      records.push(record)
    }
    if (!page.cursor) return records
    if (typeof page.cursor !== 'string' || cursors.has(page.cursor) || !page.records.length || pages >= maxPages) {
      throw new HttpError(502, 'The home does not stop paging')
    }
    cursor = page.cursor
    cursors.add(cursor)
  }
}

// Reader for one member's Space on the member's current home.
// `deadline`: no request of this reader goes on after that point in time.
export async function openReader({ pds, did, space, key, clientId, kem, guard = false, redactError = false, deadline }) {
  const keypair = await P256Keypair.create()
  let grant
  try {
    grant = await jfetch(xrpc(pds, 'com.atproto.space.authorizeSpaceSync'), {
      guard, redactError, deadline, maxBytes: 64 * 1024, body: { space, credentialKey: keypair.did(), clientAttestation: attestation(key, clientId, did) },
    })
  } catch (error) {
    if ([400, 401, 403].includes(error.status)) throw Object.assign(new HttpError(403, `Not an allowed reader of ${space}`, 'NotAllowedReader'), { answered: true })
    throw error
  }
  const headers = async () => (await createSpaceSigHeaders({
    authorization: `Atproto-Space-Credential ${grant.credential}`, audience: did, keypair,
  })).headers
  const get = async (method, query, raw, maxBytes) => jfetch(xrpc(pds, method, { space, repo: did, ...query }), { headers: await headers(), raw, maxBytes, guard, redactError, deadline, timeout: raw ? 120000 : 20000 })
  return {
    // The authenticated revision determines whether the member's copy is still current.
    async commit() {
      const mac = await encapsulate(kem)
      const { bytes, headers: responseHeaders } = await jfetch(xrpc(pds, 'com.atproto.space.getLatestCommit', { space, repo: did }), {
        headers: { ...(await headers()), 'accept-signature': formatMacRequest(COMMIT_MAC_PROFILE, mac.keyShare) }, guard, deadline, raw: true, maxBytes: 64 * 1024,
      })
      try {
        const { commit } = JSON.parse(bytes.toString('utf8'))
        if (commit?.space !== space || commit?.repo !== did || typeof commit.data?.$bytes !== 'string') throw new Error('Invalid Space commit')
        verifyCommitMac({ ...commit, data: Buffer.from(commit.data.$bytes, 'base64') }, { ...mac, headers: responseHeaders })
        return { commit }
      } catch {
        // Never repeat untrusted response content in a sync status or an operator log.
        throw new HttpError(502, 'The home returned a Space commit that could not be verified')
      }
    },
    records: (max, limits) => readSpaceRecords(
      cursor => get('com.atproto.space.listRecords', { limit: '100', ...(cursor ? { cursor } : {}) }), max, limits,
    ),
    async blobCids(max) {
      const out = []
      let cursor
      for (let pages = 0; ; pages += 1) {
        const page = await get('com.atproto.space.listBlobs', { limit: '100', ...(cursor ? { cursor } : {}) })
        out.push(...page.cids)
        if (out.length > max) throw new HttpError(413, `The Space references more than ${max} blobs`)
        if (!page.cursor) return out
        if (page.cursor === cursor || !page.cids.length || pages >= MAX_PAGES) throw new HttpError(502, 'The host does not stop paging')
        cursor = page.cursor
      }
    },
    blob: (cid, maxBytes) => get('com.atproto.space.getBlob', { cid }, true, maxBytes),
    // The Space's own archive (a STAR file), which the new home can take in whole with importRepo. The beta wants a
    // commit MAC request here too.
    async archive(maxBytes) {
      const mac = await encapsulate(kem)
      return jfetch(xrpc(pds, 'com.atproto.space.getRepo', { space, repo: did }), {
        headers: { ...(await headers()), 'accept-signature': formatMacRequest(COMMIT_MAC_PROFILE, mac.keyShare) }, raw: true, maxBytes, guard, deadline, timeout: 120000,
      })
    },
  }
}
