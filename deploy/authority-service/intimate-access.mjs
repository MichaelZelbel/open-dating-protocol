import { createHash } from 'node:crypto'
import { verifySignature } from '@atproto/crypto'

export const intimateAccessMethod = 'com.atproto.managedspace.checkAccess'
const plcDid = /^did:plc:[a-z2-7]{24}$/
const spacePattern = /^at:\/\/(did:plc:[a-z2-7]{24})\/space\/com\.opendatingprotocol\.intimateSpace\/intimate-[0-9a-f]{32}$/
const signedToken = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/i
const denied = Object.freeze({ read: false, write: false })

export class IntimateAccessError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function intimateSpaceOwner(spaceUri) {
  return typeof spaceUri === 'string' ? spacePattern.exec(spaceUri)?.[1] : undefined
}

export function intimateManager(origin) {
  const host = new URL(origin)
  if (host.protocol !== 'https:' || host.username || host.password ||
      host.href !== `${host.origin}/`) throw Error('The ODP managing app needs a public HTTPS origin')
  // did:web writes a port as %3A (a lab home on an unprivileged port); production origins have none.
  const did = `did:web:${host.hostname}${host.port ? `%3A${host.port}` : ''}`
  return {
    ref: `${did}#odp-intimate`,
    document: {
      '@context': ['https://www.w3.org/ns/did/v1'],
      id: did,
      service: [{ id: '#odp-intimate', type: 'OpenDatingProtocolIntimateAccess', serviceEndpoint: host.origin }],
    },
  }
}

function payload(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
}

// The alpha PDS creates a fresh Service Auth JWT for each call. Accept the
// algorithms used by the AT signing keys without accepting arbitrary issuers.
export async function verifyIntimateAccessToken(auth, ownerDid, manager, signingKey, now = Math.floor(Date.now() / 1000)) {
  const failure = () => new IntimateAccessError(401, 'Space service authentication failed')
  if (typeof auth !== 'string' || auth.length > 8192) throw failure()
  const parts = signedToken.exec(auth)
  if (!parts) throw failure()
  let header, claims
  try {
    header = payload(parts[1])
    claims = payload(parts[2])
  } catch {
    throw failure()
  }
  if (header?.typ !== 'JWT' || !['ES256', 'ES256K'].includes(header.alg) ||
      claims?.iss !== ownerDid || claims.aud !== manager.ref || claims.lxm !== intimateAccessMethod ||
      !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp) ||
      claims.iat > now + 5 || claims.exp <= now || claims.exp - claims.iat < 1 ||
      claims.exp - claims.iat > 90 || typeof claims.jti !== 'string' ||
      !/^[a-zA-Z0-9_-]{8,128}$/.test(claims.jti)) throw failure()
  let verified = false
  try {
    const key = await signingKey(ownerDid)
    verified = await verifySignature(key, Buffer.from(`${parts[1]}.${parts[2]}`),
      Buffer.from(parts[3], 'base64url'), { jwtAlg: header.alg, allowMalleableSig: true })
  } catch {
    // A DNS, DID, or signature failure must never produce a read grant.
  }
  if (!verified) throw failure()
  return claims
}

export function intimateAccessReplayStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS intimate_access_tokens (
    token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS intimate_access_token_expiry ON intimate_access_tokens(expires_at);`)
  const prune = db.prepare('DELETE FROM intimate_access_tokens WHERE expires_at<=?')
  const insert = db.prepare('INSERT OR IGNORE INTO intimate_access_tokens (token_hash, expires_at) VALUES (?, ?)')
  return (claims, now = Math.floor(Date.now() / 1000)) => {
    const hash = createHash('sha256').update(`${claims.iss}\0${claims.jti}`).digest('hex')
    prune.run(now)
    return insert.run(hash, claims.exp).changes === 1
  }
}

export async function checkIntimateAccess({ url, auth, manager, signingKey, claim, appIdForClient, checkRead }) {
  const spaceUri = url.searchParams.get('space')
  const ownerDid = intimateSpaceOwner(spaceUri)
  if (!ownerDid || url.searchParams.getAll('space').length !== 1 ||
      url.searchParams.getAll('repo').length > 1 || url.searchParams.getAll('clientId').length > 1)
    throw new IntimateAccessError(400, 'A valid private profile Space is required')
  const proof = await verifyIntimateAccessToken(auth, ownerDid, manager, signingKey)
  if (!claim(proof)) throw new IntimateAccessError(401, 'Space service token has already been used')

  // The PDS looks up both the reader's delegation and the app attestation before
  // sending these parameters. No app, directory token, or client can call the
  // SQL checker directly or assert a relationship of its own.
  const readerDid = url.searchParams.get('repo')
  if (!readerDid || !plcDid.test(readerDid) || readerDid === ownerDid) return denied
  const clientId = url.searchParams.get('clientId')
  const appId = clientId ? appIdForClient(clientId) : null
  if (!appId) return denied

  const approved = await checkRead({ ownerDid, readerDid, appId, spaceUri })
  return approved === true ? { read: true, write: false } : denied
}
