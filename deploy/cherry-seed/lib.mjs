#!/usr/bin/env node
// Names, secrets and keys of one Cherry Seed instance. Everything secret is generated here with
// node:crypto and written only to the instance's env file (mode 0600); no function here prints a value.
import { createHmac, generateKeyPairSync, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PRESETS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'cherry-seed', 'src', 'config', 'presets')
const APP_ID = /^[a-z][a-z0-9-]{1,40}$/
export const SLUG_MAX = 30
const TEN_YEARS_SECONDS = 10 * 365 * 24 * 3600

/** The lowercase [a-z0-9-] name a display name gives the instance's project, state directory and hosts. */
export function slugOf(name) {
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, SLUG_MAX).replace(/-+$/, '')
  if (!/^[a-z][a-z0-9-]*$/.test(slug)) throw new Error('--name must start with a letter and contain letters or digits')
  return slug
}

export function validateAppId(id) {
  if (!APP_ID.test(id)) throw new Error('--app-id must be 2-41 characters: a lowercase letter, then lowercase letters, digits or -')
  return id
}

export function validatePort(value, flag) {
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`${flag} must be a port from 1024 to 65535`)
  return port
}

export function stateDir(slug, env = process.env) {
  return path.join(env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'cherry-seed', slug)
}

/** The look presets the app ships: one file per preset, named by its id. */
export function validateLook(look) {
  const looks = fs.readdirSync(PRESETS_DIR).filter((file) => file.endsWith('.ts')).map((file) => file.slice(0, -3))
  if (!looks.includes(look)) throw new Error(`--look must be one of: ${looks.join(', ')}`)
  return look
}

const base64url = (value) => Buffer.from(value).toString('base64url')

/** An HS256 JWT in the shape Supabase's gateway and Postgres roles expect. */
export function signJwt(role, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  const head = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const body = base64url(JSON.stringify({ role, iss: 'supabase', iat: nowSeconds, exp: nowSeconds + TEN_YEARS_SECONDS }))
  return `${head}.${body}.${createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')}`
}

/** A token the home's and the functions' validators accept: [A-Za-z0-9._~-], at least 32 characters. */
export const token = (bytes = 32) => randomBytes(bytes).toString('base64url')
const hex = (bytes) => randomBytes(bytes).toString('hex')

/** A P-256 key pair as JWKs: the private one for the app's functions, the public one for the home. */
export function appKeyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const kid = token(12)
  return {
    privateJwk: { ...privateKey.export({ format: 'jwk' }), kid },
    publicJwk: { ...publicKey.export({ format: 'jwk' }), kid },
  }
}

export function generateInstance({ name, slug, appId, appPort, apiPort, withHome, look = 'cherry-seed' }) {
  const jwtSecret = hex(32)
  const keys = appKeyPair()
  const values = {
    CS_SLUG: slug,
    CS_NAME: name,
    CS_APP_ID: appId,
    CS_APP_PORT: String(appPort),
    CS_API_PORT: String(apiPort),
    CS_APP_URL: `http://localhost:${appPort}`,
    CS_API_URL: `http://api.${slug}.localhost:${apiPort}`,
    CS_WITH_HOME: withHome ? 'true' : 'false',
    CS_LOOK: look,
    POSTGRES_PASSWORD: hex(24),
    JWT_SECRET: jwtSecret,
    ANON_KEY: signJwt('anon', jwtSecret),
    SERVICE_ROLE_KEY: signJwt('service_role', jwtSecret),
  }
  if (withHome) {
    Object.assign(values, {
      CS_APP_JWK: JSON.stringify(keys.privateJwk),
      CS_APP_PUBLIC_JWK: JSON.stringify(keys.publicJwk),
      CS_FEED_TOKEN: token(),
      CS_WEBHOOK_TOKEN: token(),
      CS_MANAGED_KEY: randomBytes(32).toString('base64'),
      CS_PLC_PG_PASSWORD: hex(24),
      CS_PDS_JWT_SECRET: hex(32),
      CS_PDS_ADMIN_PASSWORD: hex(32),
      CS_PDS_PLC_KEY: hex(32),
      CS_SPACE_PASSWORD: token(),
    })
  }
  return values
}

/** Compose env-file text. Values are single-quoted, so JSON and punctuation stay literal. */
export function renderEnv(values) {
  for (const [key, value] of Object.entries(values)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key) || /['\n\r]/.test(value)) throw new Error(`Setting ${key} cannot be written to an env file`)
  }
  return `${Object.entries(values).map(([key, value]) => `${key}='${value}'`).join('\n')}\n`
}

export function parseEnv(text) {
  return Object.fromEntries(
    text.split('\n').filter(Boolean).map((line) => {
      const match = /^([A-Z][A-Z0-9_]*)='(.*)'$/s.exec(line)
      if (!match) throw new Error('The instance env file is not in the expected format')
      return [match[1], match[2]]
    }),
  )
}

export function readInstance(dir) {
  return parseEnv(fs.readFileSync(path.join(dir, 'instance.env'), 'utf8'))
}

/**
 * The settings the app's functions need once the home exists and its admission Space is known: lab mode
 * (the closed network's private names) and ODP_HOMES with this one home as the primary and no backup.
 */
export function homeSettings(values, spaceUri) {
  const host = `pds.${values.CS_SLUG}.odp.test`
  return {
    CS_LAB_MODE: 'true',
    CS_HOMES: JSON.stringify({
      primary: 'local',
      defaultBackup: null,
      homes: [{
        id: 'local', name: 'Local home', pdsUrl: `https://${host}`, handleDomain: host, backup: false,
        accountsUrl: `https://accounts.${values.CS_SLUG}.odp.test`, spaceUri, appJwk: JSON.parse(values.CS_APP_JWK),
      }],
    }),
  }
}

/** Creates the 0700 state directory and the 0600 env file; never replaces an existing env file. */
export function writeInstance(dir, values) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.chmodSync(dir, 0o700)
  const file = path.join(dir, 'instance.env')
  fs.writeFileSync(file, renderEnv(values), { mode: 0o600, flag: 'wx' })
  return file
}

function options(argv) {
  const known = new Set(['name', 'app-id', 'port', 'api-port', 'with-home', 'look', 'no-email-confirm'])
  const flags = new Set(['with-home', 'no-email-confirm'])
  const result = {}
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (!flag.startsWith('--') || !known.has(flag.slice(2))) throw new Error(`Unknown option ${flag}`)
    const key = flag.slice(2)
    if (flags.has(key)) result[key] = true
    else if (argv[index + 1] === undefined) throw new Error(`${flag} needs a value`)
    else result[key] = argv[(index += 1)]
  }
  return result
}

// `node lib.mjs init <options>` creates the instance's env file unless it exists; it prints only the state directory.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] === 'home-settings') {
      // `node lib.mjs home-settings <state dir> <space uri>` adds the home's settings to the env file.
      const [, , , dir, spaceUri] = process.argv
      const values = readInstance(dir)
      fs.writeFileSync(path.join(dir, 'instance.env'), renderEnv({ ...values, ...homeSettings(values, spaceUri) }), { mode: 0o600 })
      process.exit(0)
    }
    if (process.argv[2] !== 'init') throw new Error('Usage: node lib.mjs init --name N --port P --api-port P [--app-id ID] [--with-home] [--look ID] [--no-email-confirm]')
    const given = options(process.argv.slice(3))
    const name = given.name
    if (!name) throw new Error('--name is required')
    const slug = slugOf(name)
    const dir = stateDir(slug)
    if (!fs.existsSync(path.join(dir, 'instance.env'))) {
      writeInstance(dir, generateInstance({
        name,
        slug,
        appId: validateAppId(given['app-id'] ?? slug),
        appPort: validatePort(given.port, '--port'),
        apiPort: validatePort(given['api-port'], '--api-port'),
        withHome: Boolean(given['with-home']),
        look: validateLook(given.look ?? 'cherry-seed'),
      }))
    }
    console.log(dir)
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
