import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

// No docker here: the mail's link path in compose.yaml and the routes in kong.yml are read as text and kept in step.
// GoTrue mails <API_EXTERNAL_URL><path> and the gateway routes by path, so a path the gateway does not serve is a dead link.
const read = (name) => fs.readFileSync(new URL(`./${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const compose = read('compose.yaml')
const kong = read('kong.yml')
const production = read('compose.production.yaml')

const MAIL_PATHS = ['CONFIRMATION', 'RECOVERY', 'INVITE', 'EMAIL_CHANGE']

/** The path prefixes of the gateway's routes that need no API key (the person follows the link in a browser). */
function openRoutes() {
  const services = kong.split(/^ {2}- name: /m).slice(1)
  return services.flatMap((block) => {
    const open = /^auth-v1-open/.test(block) && !/key-auth/.test(block)
    return open ? [...block.matchAll(/paths: \[([^\]]+)\]/g)].flatMap((match) => match[1].split(',').map((path) => path.trim())) : []
  })
}

test('the link GoTrue mails for every kind of mail goes to a route the gateway serves without a key', () => {
  assert.ok(openRoutes().includes('/auth/v1/verify'), 'kong.yml serves /auth/v1/verify')
  for (const kind of MAIL_PATHS) {
    const path = new RegExp(`GOTRUE_MAILER_URLPATHS_${kind}: (\\S+)`).exec(compose)?.[1]
    assert.ok(path, `compose.yaml sets GOTRUE_MAILER_URLPATHS_${kind}`)
    assert.ok(openRoutes().some((route) => path === route || path.startsWith(`${route}/`) || path.startsWith(`${route}?`)), `${kind}: ${path} is not routed by kong.yml`)
  }
})

test('the mail path is the same for every kind of mail, and GoTrue is told where the link points and where the app is', () => {
  const paths = MAIL_PATHS.map((kind) => new RegExp(`GOTRUE_MAILER_URLPATHS_${kind}: (\\S+)`).exec(compose)?.[1])
  assert.equal(new Set(paths).size, 1)
  assert.match(compose, /API_EXTERNAL_URL: \$\{CS_API_URL\}/)
  assert.match(compose, /GOTRUE_SITE_URL: \$\{CS_APP_URL\}/)
  assert.match(compose, /GOTRUE_URI_ALLOW_LIST: \$\{CS_APP_URL\}/)
})

test('the production file limits sign-in guessing per visitor and sets the mail limit itself', () => {
  assert.match(production, /GOTRUE_RATE_LIMIT_HEADER: X-Real-IP/)
  assert.match(production, /GOTRUE_RATE_LIMIT_EMAIL_SENT: \$\{CS_RATE_LIMIT_EMAIL_SENT:-\d+\}/)
  // Kong must read the visitor from the header Caddy sets, so that GoTrue sees the visitor and not Caddy.
  assert.match(production, /KONG_REAL_IP_HEADER: X-Forwarded-For/)
  assert.match(production, /KONG_REAL_IP_RECURSIVE: "on"/)
  assert.match(production, /KONG_TRUSTED_IPS: /)
})
