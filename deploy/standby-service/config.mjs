import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { unwrapSecret, wrapSecret } from './common.mjs'
import { newAttestationKey } from './space-read.mjs'

// `admin` is true only for the operator command: the long-running service never needs the
// PDS admin password, which is used to mint one invite per takeover.
export function loadConfig(env = process.env, { admin = false } = {}) {
  const need = name => { if (!env[name]) throw new Error(`Missing ${name}`); return env[name] }
  const allowLocal = env.ODP_ALLOW_LOCAL_PLC === 'true'
  const config = {
    port: Number(env.ODP_STANDBY_PORT || 31360),
    dataDir: need('ODP_STANDBY_DATA'),
    // Loopback address of this home's own PDS, and the address people reach it at.
    pds: need('ODP_STANDBY_PDS_URL'),
    publicPds: need('ODP_STANDBY_PUBLIC_PDS_URL'),
    pdsHostname: new URL(need('ODP_STANDBY_PUBLIC_PDS_URL')).hostname,
    // Public origin of this home's accounts service; /v1/standby is served under it.
    accountsOrigin: need('ODP_STANDBY_ACCOUNTS_ORIGIN'),
    plcUrl: env.ODP_STANDBY_PLC_URL || 'https://plc.directory',
    adminPassword: admin ? need('PDS_ADMIN_PASSWORD') : undefined,
    // Optional: lets a takeover write to this home's own PDS without the PDS's rate limits. Sent to no other host.
    pdsRateLimitBypassKey: (admin && env.ODP_PDS_RATE_LIMIT_BYPASS_KEY) || undefined,
    homeName: env.ODP_HOME_NAME || 'Open Dating Protocol home',
    keySecret: env.ODP_STANDBY_KEY_SECRET || '',
    pollSeconds: Number(env.ODP_STANDBY_POLL_SECONDS || 60),
    memberEmailDomain: env.ODP_STANDBY_MEMBER_EMAIL_DOMAIN || 'members.invalid',
    // A takeover without --force needs the standby's own polling to have seen the primary down this long.
    minPrimaryDownMinutes: Number(env.ODP_STANDBY_MIN_PRIMARY_DOWN_MINUTES ?? 30),
    // A copy last confirmed current more than this long before the primary went down is "old" (--accept-old-copy).
    maxCopyGapMinutes: Number(env.ODP_STANDBY_MAX_COPY_GAP_MINUTES ?? 15),
    // Pause between the connection attempts of the takeover's own check of the primary (three attempts).
    probeGapSeconds: Number(env.ODP_STANDBY_PROBE_GAP_SECONDS ?? 4),
    allowLocal,
  }
  if (!Number.isFinite(config.pollSeconds) || config.pollSeconds < 1) throw new Error('ODP_STANDBY_POLL_SECONDS must be a number of seconds, 1 or more')
  for (const [name, value] of [['ODP_STANDBY_MIN_PRIMARY_DOWN_MINUTES', config.minPrimaryDownMinutes], ['ODP_STANDBY_MAX_COPY_GAP_MINUTES', config.maxCopyGapMinutes], ['ODP_STANDBY_PROBE_GAP_SECONDS', config.probeGapSeconds]]) {
    if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a number, 0 or more`)
  }
  // Checked here because a header with such a value fails later with an error that repeats it.
  if (config.pdsRateLimitBypassKey && !/^[\x21-\x7e]+$/.test(config.pdsRateLimitBypassKey)) throw new Error('ODP_PDS_RATE_LIMIT_BYPASS_KEY has a space or a character that a header cannot carry')
  if (config.keySecret.length < 16) throw new Error('Set ODP_STANDBY_KEY_SECRET to a random value of at least 16 characters; it wraps the standby keys on disk')
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(config.pds)) throw new Error('The PDS admin endpoint must be loopback')
  if (new URL(config.accountsOrigin).protocol !== 'https:') throw new Error('ODP_STANDBY_ACCOUNTS_ORIGIN must be https')
  if (config.plcUrl !== 'https://plc.directory' && !(allowLocal && /^http:\/\/[a-z0-9.-]+(:\d+)?$/.test(config.plcUrl))) {
    throw new Error('The PLC directory must be public or an explicitly enabled local lab')
  }
  fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 })
  // The operator does not sign client attestations. In particular, a root invocation
  // of the operator command must not create or replace the service user's key file.
  if (!admin) config.attestationKey = loadAttestationKey(config.dataDir, config.keySecret)
  return config
}

function loadAttestationKey(dataDir, secret) {
  const file = path.join(dataDir, 'attestation-key.json')
  let stored
  try { stored = JSON.parse(fs.readFileSync(file, 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  if (stored?.wrapped !== undefined && !stored.wrapped?.startsWith?.('v1:')) throw new Error('The saved standby attestation key has an unknown format')
  const key = stored?.wrapped ? JSON.parse(unwrapSecret(secret, stored.wrapped))
    : stored === undefined ? newAttestationKey(`standby-${Date.now().toString(36)}`) : stored
  if (!key?.kid || !key.publicJwk || !key.privateJwk) throw new Error('The saved standby attestation key is incomplete')
  if (stored?.wrapped) return key
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporary, JSON.stringify({ wrapped: wrapSecret(secret, JSON.stringify(key)) }), { mode: 0o600, flag: 'wx', flush: true })
    if (stored) fs.renameSync(temporary, file)
    else {
      try { fs.linkSync(temporary, file) }
      catch (error) {
        // A concurrent first startup installed its complete file first.
        if (error.code === 'EEXIST') return loadAttestationKey(dataDir, secret)
        throw error
      }
    }
    return key
  } finally { fs.rmSync(temporary, { force: true }) }
}
