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

export function generateInstance({ name, slug, appId, appPort, apiPort, homePort = 9443, withHome, look = 'cherry-seed' }) {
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
      CS_HOME_PORT: String(homePort),
      CS_FEED_TOKEN: token(),
      CS_WEBHOOK_TOKEN: token(),
      CS_MANAGED_KEY: randomBytes(32).toString('base64'),
      // The key the database's job (or the lab) shows the chat copy writer of odp-managed (ODP_CHAT_COPIES_KEY).
      CS_CHAT_COPIES_KEY: randomBytes(32).toString('base64url'),
      CS_PLC_PG_PASSWORD: hex(24),
      CS_PDS_JWT_SECRET: hex(32),
      CS_PDS_ADMIN_PASSWORD: hex(32),
      CS_PDS_PLC_KEY: hex(32),
      CS_SPACE_PASSWORD: token(),
    })
  }
  return values
}

/**
 * Compose env-file text. A value is single-quoted, so JSON and punctuation stay literal. A value with an
 * apostrophe, or ending in a backslash (Compose reads backslash + apostrophe inside single quotes as an
 * apostrophe), is double-quoted instead: `\\`, `\"` and `$$` stand for the three characters Compose reads
 * specially there. The shell readers (`setting()` in up.sh, the installer's sed lines) read only values
 * the generator makes, which never contain an apostrophe, so they keep reading the single-quoted form.
 */
function renderValue(value) {
  if (!value.includes("'") && !value.endsWith('\\')) return `'${value}'`
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '$$$$')}"`
}

export function renderEnv(values) {
  for (const [key, value] of Object.entries(values)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key) || /[\n\r]/.test(value)) throw new Error(`Setting ${key} cannot be written to an env file`)
  }
  return `${Object.entries(values).map(([key, value]) => `${key}=${renderValue(value)}`).join('\n')}\n`
}

export function parseEnv(text) {
  return Object.fromEntries(
    text.split(/\r?\n/).filter((line) => line.trim() && !/^\s*#/.test(line)).map((line) => {
      const match = /^([A-Z][A-Z0-9_]*)=(?:'(.*)'|"(.*)")$/s.exec(line)
      if (!match) throw new Error('The instance env file is not in the expected format')
      if (match[2] !== undefined) return [match[1], match[2]]
      return [match[1], match[3].replace(/\\(["\\])|\$\$/g, (_, escaped) => escaped ?? '$')]
    }),
  )
}

export function readInstance(dir) {
  return parseEnv(fs.readFileSync(path.join(dir, 'instance.env'), 'utf8'))
}

/**
 * The settings the app's functions need once a home exists and its admission Space is known: lab mode
 * (the closed network's private names) and ODP_HOMES with that home as the primary and no backup.
 * `home` names the home's slug and https port; an instance with its own home is that home, and the apps of
 * the kept demo each point at the one home they share.
 */
export function sharedHomeSettings(values, { slug, port, spaceUri, pdsHost, accountsHost }) {
  // Service names end in .localhost so a browser resolves them to loopback; atproto refuses that
  // ending for handles, which keep the .odp.test domain.
  return {
    CS_LAB_MODE: 'true',
    CS_HOMES: JSON.stringify({
      primary: 'local',
      defaultBackup: null,
      homes: [{
        id: 'local', name: 'Local home', pdsUrl: `https://${pdsHost ?? `pds.${slug}.localhost:${port}`}`, handleDomain: `pds.${slug}.odp.test`, backup: false,
        accountsUrl: `https://${accountsHost ?? `accounts.${slug}.localhost:${port}`}`, spaceUri, appJwk: JSON.parse(values.CS_APP_JWK),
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

function replaceInstance(dir, values) {
  const contents = renderEnv(values)
  const staging = fs.mkdtempSync(path.join(dir, '.instance-env-'))
  const file = path.join(staging, 'instance.env')
  try {
    fs.writeFileSync(file, contents, { mode: 0o600, flag: 'wx' })
    fs.renameSync(file, path.join(dir, 'instance.env'))
  } finally {
    fs.rmSync(file, { force: true })
    fs.rmdirSync(staging)
  }
}

/** The feed token the home registers for an app has the `odp_` form its admission service checks. */
const FEED_PREFIX = 'odp_'

/**
 * What a server for real people changes in an instance's env file: the public addresses (the app at the
 * domain, the API at api.<domain>), the mail account GoTrue sends sign-up mail through, and, once the home
 * exists, ODP_HOMES with that home as the primary. Addresses are confirmed by mail unless `noEmailConfirm` (the
 * installer's test switch) confirms them on sign-up. Everything already in the file (every secret) is kept.
 *
 * A second run's answers reach the app too: `name`, `appPort`, `apiPort` and `look`, when given, replace what the
 * file holds (`init` never touches an existing file). The app's id is the exception: the home keeps its
 * members' sharing choices under it, so a different id is refused with a sentence that says what to do.
 */
export function productionSettings(values, { domain, smtpUrl, emailFrom, supportEmail, home, noEmailConfirm = false, name, appId, appPort, apiPort, look }) {
  const shape = 'ODP_SMTP_URL must be smtps://user:password@host:465/'
  if (appId !== undefined && appId !== values.CS_APP_ID) {
    throw new Error(`This app already has the id "${values.CS_APP_ID}" at its home, and the id cannot change to "${appId}": ` +
      `the home keeps its members' sharing choices under it. Run again with --app-id ${values.CS_APP_ID} (or leave --app-id out), ` +
      'or give this app another name to install a second app.')
  }
  const applied = {}
  if (name !== undefined) applied.CS_NAME = name
  if (appPort !== undefined || apiPort !== undefined) {
    const nextApp = validatePort(appPort ?? values.CS_APP_PORT, '--app-port')
    const nextApi = validatePort(apiPort ?? values.CS_API_PORT, '--api-port')
    if (nextApp === nextApi) throw new Error('--app-port and --api-port must be two different ports')
    Object.assign(applied, { CS_APP_PORT: String(nextApp), CS_API_PORT: String(nextApi) })
  }
  if (look !== undefined) applied.CS_LOOK = validateLook(look)
  if (!smtpUrl) throw new Error(shape)
  const smtp = new URL(smtpUrl)
  if (!['smtp:', 'smtps:'].includes(smtp.protocol) || !smtp.hostname) throw new Error(shape)
  const settings = {
    ...applied,
    CS_APP_URL: `https://${domain}`,
    CS_API_URL: `https://api.${domain}`,
    CS_SMTP_HOST: smtp.hostname,
    CS_SMTP_PORT: smtp.port || (smtp.protocol === 'smtps:' ? '465' : '587'),
    CS_SMTP_USER: decodeURIComponent(smtp.username),
    CS_SMTP_PASS: decodeURIComponent(smtp.password),
    CS_SMTP_FROM: emailFrom,
    // Where members' reports go and what pages and mails show as the contact.
    ...(supportEmail === undefined ? {} : { CS_SUPPORT_EMAIL: supportEmail }),
    CS_MAILER_AUTOCONFIRM: noEmailConfirm ? 'true' : 'false',
    CS_FEED_TOKEN: values.CS_FEED_TOKEN.startsWith(FEED_PREFIX) ? values.CS_FEED_TOKEN : FEED_PREFIX + values.CS_FEED_TOKEN,
    CS_CHAT_COPIES_KEY: values.CS_CHAT_COPIES_KEY || token(),
  }
  if (home) {
    // The app stops at a key it cannot use, for every member: such a key is never written.
    if (home.rateLimitKey && !/^[\x21-\x7e]{32,}$/.test(home.rateLimitKey)) {
      throw new Error('ODP_HOME_RATE_LIMIT_KEY must have at least 32 characters and no spaces')
    }
    settings.CS_HOMES = JSON.stringify({
      primary: 'home',
      defaultBackup: null,
      homes: [{
        id: 'home', name: home.name, pdsUrl: `https://${home.pdsHost}`, handleDomain: home.pdsHost, backup: false,
        accountsUrl: `https://${home.accountsHost}`, spaceUri: home.spaceUri, appJwk: JSON.parse(values.CS_APP_JWK),
        // This server signs in for every member, so without the key its home would soon count them as one guesser.
        ...(home.rateLimitKey ? { rateLimitKey: home.rateLimitKey } : {}),
      }],
    })
  }
  return settings
}

/** The home's entry for this app: its `supabase-adult` adapter, key, webhook and the origin it signs in from. */
export function partnerEntry(values) {
  return {
    type: 'supabase-adult',
    name: values.CS_NAME,
    origin: values.CS_APP_URL,
    url: values.CS_API_URL,
    publicKey: values.ANON_KEY,
    serviceKey: values.SERVICE_ROLE_KEY,
    profilePublicJwk: JSON.parse(values.CS_APP_PUBLIC_JWK),
    webhook: { url: `${values.CS_API_URL}/functions/v1/odp-bind`, token: values.CS_WEBHOOK_TOKEN },
  }
}

function options(argv) {
  const known = new Set(['name', 'app-id', 'port', 'api-port', 'home-port', 'with-home', 'look', 'no-email-confirm'])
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

/**
 * Whether Node was started with the module of this address, not with another that imports it. Real paths are
 * compared: a checkout may be reached through a link, and a module's own address never holds one. The first
 * argument is no file at all when code comes with `node -e`, so a path that cannot be read is a no.
 */
export function startedWith(moduleUrl) {
  try { return fs.realpathSync(process.argv[1]) === fileURLToPath(moduleUrl) } catch { return false }
}

// `node lib.mjs init <options>` creates the instance's env file unless it exists; it prints only the state directory.
if (startedWith(import.meta.url)) {
  try {
    if (process.argv[2] === 'setting-keys') {
      console.log(Object.keys(readInstance(process.argv[3])).join('\n'))
      process.exit(0)
    }
    if (process.argv[2] === 'endpoints') {
      const [, , , dir, format] = process.argv
      const values = readInstance(dir)
      const appPort = validatePort(values.CS_APP_PORT, 'CS_APP_PORT')
      const apiPort = validatePort(values.CS_API_PORT, 'CS_API_PORT')
      const homePort = values.CS_HOME_PORT === undefined ? undefined : validatePort(values.CS_HOME_PORT, 'CS_HOME_PORT')
      if (format === 'ports') console.log([appPort, apiPort, homePort].filter(Number.isInteger).join('\n'))
      else {
        const { CS_NAME: name, CS_APP_URL: appUrl, CS_API_URL: apiUrl } = values
        if (!appUrl || !apiUrl) throw new Error('The instance env file is missing an endpoint URL')
        if (format === 'app-url') console.log(appUrl)
        else if (format === undefined) console.log(JSON.stringify({ name, appUrl, apiUrl, appPort, apiPort, homePort }))
        else throw new Error(`Unknown endpoint format: ${format}`)
      }
      process.exit(0)
    }
    if (process.argv[2] === 'home-settings') {
      // `node lib.mjs home-settings <state dir> <space uri>` adds the home's settings to the env file.
      const [, , , dir, spaceUri] = process.argv
      const values = readInstance(dir)
      replaceInstance(dir, { ...values, ...sharedHomeSettings(values, { slug: values.CS_SLUG, port: values.CS_HOME_PORT ?? '9443', spaceUri }) })
      process.exit(0)
    }
    if (process.argv[2] === 'production') {
      // `ODP_SMTP_URL=smtps://… [ODP_HOME_RATE_LIMIT_KEY=…] node lib.mjs production <state dir> --domain D --email-from E [--support-email S] [--no-email-confirm] [--name N]
      // [--app-id ID] [--app-port P] [--api-port P] [--look ID] [--home-name N --home-pds-host H --home-accounts-host H --space-uri U]`
      // rewrites the addresses, mail, ports, look and home settings of an instance. A changed --app-id is refused.
      const [, , , dir, ...rest] = process.argv
      const given = {}
      for (let index = 0; index < rest.length; index += 2) {
        if (rest[index] === '--no-email-confirm') { given['no-email-confirm'] = true; index -= 1; continue }
        if (!rest[index]?.startsWith('--') || rest[index + 1] === undefined) throw new Error(`Bad option ${rest[index]}`)
        given[rest[index].slice(2)] = rest[index + 1]
      }
      // The mail password stays out of the command line, where any local user could read it.
      if (given['smtp-url'] !== undefined) throw new Error('--smtp-url is not accepted here; set ODP_SMTP_URL')
      if (given['home-rate-limit-key'] !== undefined) throw new Error('--home-rate-limit-key is not accepted here; set ODP_HOME_RATE_LIMIT_KEY')
      const values = readInstance(dir)
      const home = given['space-uri']
        ? { name: given['home-name'], pdsHost: given['home-pds-host'], accountsHost: given['home-accounts-host'], spaceUri: given['space-uri'], rateLimitKey: process.env.ODP_HOME_RATE_LIMIT_KEY }
        : undefined
      const next = {
        ...values,
        ...productionSettings(values, {
          domain: given.domain, smtpUrl: process.env.ODP_SMTP_URL, emailFrom: given['email-from'], supportEmail: given['support-email'], home, noEmailConfirm: given['no-email-confirm'] === true,
          name: given.name, appId: given['app-id'], appPort: given['app-port'], apiPort: given['api-port'], look: given.look,
        }),
      }
      replaceInstance(dir, next)
      process.exit(0)
    }
    if (process.argv[2] === 'partner') {
      // `node lib.mjs partner <state dir> <file> [current partners file]` writes this app's entry, joined with the
      // apps in the current file, as the home's partners file (mode 0600).
      const [, , , dir, file, currentFile] = process.argv
      const values = readInstance(dir)
      const current = currentFile && fs.existsSync(currentFile) ? JSON.parse(fs.readFileSync(currentFile, 'utf8')) : {}
      // The apps the home already has, plus this app's entry (replacing its own earlier one).
      const partners = { ...current, [values.CS_APP_ID]: partnerEntry(values) }
      fs.writeFileSync(`${file}.new`, JSON.stringify(partners, null, 2) + '\n', { mode: 0o600 })
      fs.renameSync(`${file}.new`, file)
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
        homePort: given['home-port'] === undefined ? 9443 : validatePort(given['home-port'], '--home-port'),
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
