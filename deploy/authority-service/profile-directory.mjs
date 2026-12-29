import { createPublicKey, randomUUID } from 'node:crypto'

const profileType = 'com.opendatingprotocol.datingSpace'
const didPattern = /^did:plc:[a-z2-7]{24}$/

export class ProfileDirectoryError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function ownerProfileSpace(did) {
  if (!didPattern.test(did)) throw new ProfileDirectoryError(400, 'An AT profile identity is required')
  return `at:space/${did}/${profileType}/profile`
}

function httpsOrigin(value) {
  const origin = new URL(value)
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.href !== `${origin.origin}/`) {
    throw Error('Profile app origin must be an HTTPS origin')
  }
  return origin.origin
}

function publicAppKey(value) {
  if (!value || value.kty !== 'EC' || value.crv !== 'P-256' || Object.hasOwn(value, 'd') ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(value.kid ?? '') ||
      !/^[a-zA-Z0-9_-]{43}$/.test(value.x ?? '') || !/^[a-zA-Z0-9_-]{43}$/.test(value.y ?? '')) {
    throw Error('Profile apps require a public P-256 signing key with a key ID')
  }
  const key = { kty: 'EC', crv: 'P-256', x: value.x, y: value.y, kid: value.kid, use: 'sig', alg: 'ES256' }
  createPublicKey({ key, format: 'jwk' })
  return key
}

// The verified partner registry already decides which companies may join the network.
// A partner becomes selectable only when it also provides a key for Space attestation.
export function profileAppRegistry(partners, accountsOrigin) {
  const origin = httpsOrigin(accountsOrigin)
  const apps = new Map()
  const keys = new Map()
  for (const [id, partner] of Object.entries(partners)) {
    const supplied = partner.profilePublicJwk
    if (!supplied) continue
    const name = partner.name
    if (typeof name !== 'string' || !name.trim() || name.length > 80) throw Error(`Profile app ${id} needs a name`)
    const clientId = `${origin}/v1/apps/${id}/client-metadata.json`
    apps.set(id, { id, name: name.trim(), clientId })
    keys.set(id, publicAppKey(supplied))
  }
  return {
    list: () => Array.from(apps.values()),
    has: id => apps.has(id),
    metadata(id) {
      const app = apps.get(id)
      if (!app) throw new ProfileDirectoryError(404, 'Unknown profile app')
      return {
        client_id: app.clientId,
        client_name: app.name,
        client_uri: httpsOrigin(partners[id].origin),
        redirect_uris: [`${origin}/v1/apps/${id}/oauth/callback`],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: 'atproto',
        application_type: 'web',
        token_endpoint_auth_method: 'private_key_jwt',
        token_endpoint_auth_signing_alg: 'ES256',
        dpop_bound_access_tokens: true,
        jwks: { keys: [keys.get(id)] },
      }
    },
  }
}

export function resolveProfileSharing(input, registry, originatingAppId = 'cherishly') {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new ProfileDirectoryError(400, 'Choose a valid profile sharing option')
  const { mode, appIds = [] } = input
  if (!registry.has(originatingAppId)) throw new ProfileDirectoryError(503, 'Profile sharing is unavailable')
  const homeOnly = mode === 'home-only' || (mode === 'cherishly-only' && originatingAppId === 'cherishly')
  if ((!homeOnly && mode !== 'selected' && mode !== 'all') || !Array.isArray(appIds) || appIds.length > 128 ||
      new Set(appIds).size !== appIds.length || appIds.some(id => typeof id !== 'string' || !registry.has(id))) {
    throw new ProfileDirectoryError(400, 'Choose a valid profile sharing option')
  }
  const selected = appIds.filter(id => id !== originatingAppId)
  if (mode === 'selected' && !selected.length) throw new ProfileDirectoryError(400, 'Choose at least one other app')
  if (homeOnly && selected.length) throw new ProfileDirectoryError(400, 'Home-only profiles have no other apps')
  // The owner-side writer has already applied this list to the native policy.
  // Never widen it just because a new partner has joined the registry.
  return { mode, appIds: selected.sort() }
}

// Apps remember the number of the last event they read and ask only for later ones. A home restored from a backup
// would give the same numbers out again, and an app that is already past them would never hear of them, a member who
// stopped sharing included. So at every start the numbers go on from the clock (milliseconds), which lies above all
// that were given out before. Gaps mean nothing; the numbers only ever rise.
export function keepFeedNumbersRising(db, tables, now = Date.now()) {
  const raise = db.prepare('UPDATE sqlite_sequence SET seq=max(seq,?) WHERE name=?')
  const add = db.prepare('INSERT INTO sqlite_sequence (name,seq) VALUES (?,?)')
  for (const table of tables) if (raise.run(now, table).changes === 0) add.run(table, now)
}

export function profileDirectory(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS owner_profiles (
    profile_id TEXT PRIMARY KEY,
    did TEXT UNIQUE NOT NULL
  );
  CREATE TABLE IF NOT EXISTS owner_profile_apps (
    app_id TEXT NOT NULL,
    profile_id TEXT NOT NULL REFERENCES owner_profiles(profile_id),
    PRIMARY KEY (app_id, profile_id)
  );
  CREATE INDEX IF NOT EXISTS owner_profile_apps_by_profile ON owner_profile_apps(profile_id);
  CREATE TABLE IF NOT EXISTS owner_profile_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    app_id TEXT NOT NULL,
    profile_id TEXT NOT NULL REFERENCES owner_profiles(profile_id)
  );
  CREATE INDEX IF NOT EXISTS owner_profile_events_by_app ON owner_profile_events(app_id, seq);`)

  const find = db.prepare('SELECT profile_id FROM owner_profiles WHERE did=?')
  const addProfile = db.prepare('INSERT INTO owner_profiles (profile_id, did) VALUES (?,?)')
  const findApps = db.prepare('SELECT app_id FROM owner_profile_apps WHERE profile_id=?')
  const addApp = db.prepare('INSERT INTO owner_profile_apps (app_id, profile_id) VALUES (?,?)')
  const removeApp = db.prepare('DELETE FROM owner_profile_apps WHERE app_id=? AND profile_id=?')
  const addEvent = db.prepare('INSERT INTO owner_profile_events (app_id, profile_id) VALUES (?,?)')
  const readEvents = db.prepare(`SELECT event.seq, event.profile_id AS profileId,
    CASE WHEN allowed.app_id IS NOT NULL AND member.status='active' THEN profile.did END AS did
    FROM owner_profile_events AS event
    JOIN owner_profiles AS profile ON profile.profile_id=event.profile_id
    JOIN memberships AS member ON member.did=profile.did
    LEFT JOIN owner_profile_apps AS allowed ON allowed.profile_id=event.profile_id AND allowed.app_id=event.app_id
    WHERE event.app_id=? AND event.seq>? ORDER BY event.seq LIMIT ?`)

  return {
    // Called inside the authority's replay-protection transaction.
    update(did, nextApps) {
      const existing = find.get(did)
      if (!existing && nextApps.length === 0) return
      const profileId = existing?.profile_id ?? randomUUID()
      if (!existing) addProfile.run(profileId, did)
      const prior = new Set(findApps.all(profileId).map(row => row.app_id))
      const next = new Set(nextApps)
      for (const id of prior) {
        if (!next.has(id)) {
          removeApp.run(id, profileId)
          addEvent.run(id, profileId)
        }
      }
      for (const id of next) {
        if (!prior.has(id)) {
          addApp.run(id, profileId)
          addEvent.run(id, profileId)
        }
      }
    },
    page(clientId, after, limit) {
      // A revocation redacts the DID and record URL from every page, even for a
      // client catching up from zero. The opaque ID lets existing clients remove a listing.
      return readEvents.all(clientId, after, limit).map(({ seq, profileId, did }) =>
        did ? { seq, profileId, did, spaceUri: ownerProfileSpace(did), removed: false }
            : { seq, profileId, removed: true })
    },
  }
}
