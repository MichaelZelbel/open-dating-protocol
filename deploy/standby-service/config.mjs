import fs from 'node:fs'
import path from 'node:path'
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
    homeName: env.ODP_HOME_NAME || 'Open Dating Protocol home',
    keySecret: env.ODP_STANDBY_KEY_SECRET || '',
    pollSeconds: Number(env.ODP_STANDBY_POLL_SECONDS || 60),
    memberEmailDomain: env.ODP_STANDBY_MEMBER_EMAIL_DOMAIN || 'members.invalid',
    allowLocal,
  }
  if (!Number.isFinite(config.pollSeconds) || config.pollSeconds < 1) throw new Error('ODP_STANDBY_POLL_SECONDS must be a number of seconds, 1 or more')
  if (config.keySecret.length < 16) throw new Error('Set ODP_STANDBY_KEY_SECRET to a random value of at least 16 characters; it wraps the rotation keys on disk')
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(config.pds)) throw new Error('The PDS admin endpoint must be loopback')
  if (new URL(config.accountsOrigin).protocol !== 'https:') throw new Error('ODP_STANDBY_ACCOUNTS_ORIGIN must be https')
  if (config.plcUrl !== 'https://plc.directory' && !(allowLocal && /^http:\/\/[a-z0-9.-]+(:\d+)?$/.test(config.plcUrl))) {
    throw new Error('The PLC directory must be public or an explicitly enabled local lab')
  }
  fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 })
  config.attestationKey = loadAttestationKey(config.dataDir)
  return config
}

function loadAttestationKey(dataDir) {
  const file = path.join(dataDir, 'attestation-key.json')
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'))
  const key = newAttestationKey(`standby-${Date.now().toString(36)}`)
  fs.writeFileSync(file, JSON.stringify(key), { mode: 0o600, flag: 'wx' })
  return key
}
