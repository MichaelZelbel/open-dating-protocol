#!/usr/bin/env node
// Two small helpers of up.sh, kept beside lib.mjs:
//   node instance-tools.mjs set-ports <state dir> [--port P] [--api-port P] [--home-port P]
//       changes the ports a stopped instance was made with, and everything derived from them
//   node instance-tools.mjs redact <state dir>
//       copies stdin to stdout with every secret of the instance (and any password in a URL) hidden
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readInstance, renderEnv, validatePort } from './lib.mjs'

/**
 * The instance's settings with new ports. The address of the app and of the API, and the home's port, are
 * rewritten with them; an instance a server made (addresses of a real domain) keeps its addresses.
 * A home port for an instance without a home is refused.
 */
export function changePorts(values, { port, apiPort, homePort }) {
  const next = { ...values }
  const appPort = port === undefined ? undefined : validatePort(port, '--port')
  const api = apiPort === undefined ? undefined : validatePort(apiPort, '--api-port')
  if (appPort !== undefined) {
    if (values.CS_APP_URL === `http://localhost:${values.CS_APP_PORT}`) next.CS_APP_URL = `http://localhost:${appPort}`
    next.CS_APP_PORT = String(appPort)
  }
  if (api !== undefined) {
    if (values.CS_API_URL === `http://api.${values.CS_SLUG}.localhost:${values.CS_API_PORT}`) next.CS_API_URL = `http://api.${values.CS_SLUG}.localhost:${api}`
    next.CS_API_PORT = String(api)
  }
  if (homePort !== undefined) {
    if (values.CS_WITH_HOME !== 'true') throw new Error('--home-port needs an instance with a home (--with-home)')
    next.CS_HOME_PORT = String(validatePort(homePort, '--home-port'))
  }
  return next
}

const SECRET_KEY = /(PASSWORD|SECRET|PASS|TOKEN|KEY|JWK)/
const MIN_SECRET_LENGTH = 8

/** Text with the value of every secret setting, and the password of every URL, replaced by <hidden>. */
export function redactSecrets(text, values) {
  const secrets = Object.entries(values)
    .filter(([key, value]) => SECRET_KEY.test(key) && value.length >= MIN_SECRET_LENGTH)
    .map(([, value]) => value)
    // The longest first, so a secret that contains another one is hidden whole.
    .sort((a, b) => b.length - a.length)
  let result = text
  for (const secret of secrets) result = result.split(secret).join('<hidden>')
  return result.replace(/(:\/\/[^\s/:@]+:)[^\s/@]+@/g, '$1<hidden>@')
}

function writeValues(dir, values) {
  const file = path.join(dir, 'instance.env')
  const staging = `${file}.new`
  fs.writeFileSync(staging, renderEnv(values), { mode: 0o600 })
  fs.renameSync(staging, file)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [, , command, dir, ...rest] = process.argv
    if (command === 'set-ports') {
      const given = {}
      for (let index = 0; index < rest.length; index += 2) {
        const flag = rest[index]
        if (!['--port', '--api-port', '--home-port'].includes(flag) || rest[index + 1] === undefined) throw new Error(`Bad option ${flag}`)
        given[flag.slice(2) === 'api-port' ? 'apiPort' : flag.slice(2) === 'home-port' ? 'homePort' : 'port'] = rest[index + 1]
      }
      writeValues(dir, changePorts(readInstance(dir), given))
    } else if (command === 'redact') {
      process.stdout.write(redactSecrets(fs.readFileSync(0, 'utf8'), readInstance(dir)))
    } else {
      throw new Error('Usage: node instance-tools.mjs set-ports <state dir> [--port P] [--api-port P] [--home-port P] | redact <state dir>')
    }
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
