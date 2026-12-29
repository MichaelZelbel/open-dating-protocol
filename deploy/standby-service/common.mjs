import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto'
import dns from 'node:dns/promises'
import https from 'node:https'
import net from 'node:net'

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message)
    this.status = status
    this.code = code
  }
}

export const didPattern = /^did:plc:[a-z2-7]{24}$/
export const appIdPattern = /^[a-z][a-z0-9-]{1,40}$/
export const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex')
export const b64u = bytes => Buffer.from(bytes).toString('base64url')

// Canonical JSON so the app and the standby compute the same digest of a profile.
export function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}
// records: [{collection, rkey, value}]. Blob references are inside the values.
export function contentDigest(records) {
  const lines = records.map(r => `${r.collection}/${r.rkey} ${sha256Hex(stable(r.value))}`).sort()
  return sha256Hex(lines.join('\n'))
}

const blocked = new net.BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(address, prefix, 'ipv4')
for (const [address, prefix] of [
  ['2001:db8::', 32], ['2001::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['::1', 128], ['::', 128],
  // Not ::ffff:0:0/96: Node checks an IPv4 address against the IPv6 rules as a mapped address, so that
  // entry would block every public IPv4 address. A mapped private address is still caught by the IPv4 rules.
  ['64:ff9b::', 96], ['64:ff9b:1::', 48],
]) blocked.addSubnet(address, prefix, 'ipv6')
// An IPv4-mapped IPv6 address (::ffff:a.b.c.d, or ::ffff:abcd:ef01) is checked as the IPv4 address it carries,
// so the guard does not depend on how Node compares the two families.
function mappedIpv4(address) {
  const m = /^::ffff:(?:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/i.exec(address)
  if (!m) return null
  if (m[1]) return m[1]
  const hi = parseInt(m[2], 16), lo = parseInt(m[3], 16)
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
}
export const isBlocked = (address, family) => {
  const v4 = family === 6 ? mappedIpv4(address) : null
  if (v4) return blocked.check(v4, 'ipv4')
  return blocked.check(address, family === 6 ? 'ipv6' : 'ipv4')
}
/** What a custom `lookup` must hand back: Node 20+ sets options.all and wants a list. */
export const lookupAnswer = (options, address, family, callback) =>
  options?.all ? callback(null, [{ address, family }]) : callback(null, address, family)

// The primary PDS URL comes from a DID document that its owner controls. Without this
// check a member could point the standby at an internal address. The lab sets
// ODP_ALLOW_LOCAL_PLC=true because every name there is a private test name.
// This early check gives a clean error; the connection itself is checked again (below).
export async function assertPublicHttps(urlText, allowLocal = false) {
  const url = new URL(urlText)
  if (url.protocol !== 'https:' || url.username || url.password) throw new HttpError(400, 'The primary home must be an HTTPS address')
  if (allowLocal) return url.origin
  const addresses = net.isIP(url.hostname)
    ? [{ address: url.hostname.replace(/^\[|\]$/g, ''), family: net.isIP(url.hostname.replace(/^\[|\]$/g, '')) }]
    : await dns.lookup(url.hostname, { all: true })
  if (!addresses.length || addresses.some(a => isBlocked(a.address, a.family))) {
    throw new HttpError(400, 'The primary home resolves to a non-public address')
  }
  return url.origin
}

// A DNS name can change its answer between the check above and the connection. This
// transport resolves inside the connection, so the address that was checked is the
// address that is used.
function guardedRequest(url, { method, headers, payload, timeout }) {
  return new Promise((resolve, reject) => {
    // An IP address in the URL skips name resolution, so it has to be checked here.
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '')
    if (net.isIP(host) && isBlocked(host, net.isIP(host))) return reject(new HttpError(400, 'The primary home resolves to a non-public address'))
    const timeoutError = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
    let request
    // `timeout` below is an idle timeout; this is the total deadline for the whole exchange.
    const deadline = setTimeout(() => request?.destroy(timeoutError()), timeout)
    try {
      request = https.request(url, {
        method, headers: Object.fromEntries(headers), timeout,
        lookup: (hostname, options, callback) => dns.lookup(hostname, { ...options, all: false }).then(({ address, family }) => {
          if (isBlocked(address, family)) throw new HttpError(400, 'The primary home resolves to a non-public address')
          return lookupAnswer(options, address, family, callback)
        }).catch(callback),
      }, response => {
        try {
          resolve({
            ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode,
            headers: new Headers(Object.entries(response.headers).filter(([, v]) => typeof v === 'string')), body: response,
          })
        } catch (error) { response.destroy(); reject(error) }
      })
    } catch (error) {
      // https.request rejects some header values synchronously.
      clearTimeout(deadline)
      return reject(error)
    }
    request.on('timeout', () => request.destroy(timeoutError()))
    request.on('error', error => { clearTimeout(deadline); reject(error) })
    request.on('close', () => clearTimeout(deadline))
    request.end(payload)
  })
}

// An error made from a real HTTP answer of the server, as opposed to one made here (a refused address, a
// timeout). The takeover check needs the difference: any answer means the server is alive.
const answeredBy = error => Object.assign(error, { answered: true })

// How long a server that answered 429 asks to wait, in milliseconds, or null when it does not say. A PDS sends
// `Retry-After` in seconds and `RateLimit-Reset` as the time of the reset in epoch seconds.
export function retryAfterMs(headers, now = Date.now()) {
  const after = headers.get('retry-after')
  if (after && /^\d+$/.test(after.trim())) return Number(after) * 1000
  const reset = Number(headers.get('ratelimit-reset'))
  if (reset > 1e9) return Math.max(0, reset * 1000 - now)
  return reset > 0 ? reset * 1000 : null
}

async function readCapped(body, maxBytes) {
  const parts = []
  let size = 0
  for await (const part of body) {
    size += part.length
    if (size > maxBytes) throw answeredBy(new HttpError(413, 'Response too large'))
    parts.push(part)
  }
  return Buffer.concat(parts)
}

// Text that somebody else wrote, for one line of a log, an error or a status: cut short, and without the characters
// that start a new line, turn the direction of the text or steer a terminal.
export const logText = (text, max = 300) => String(text).slice(0, max)
  .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, char => `\\u${char.codePointAt(0).toString(16).padStart(4, '0')}`)
// The name of an error (`RepoNotFound`) in an answer that is otherwise not looked at.
const errorName = bytes => {
  try {
    const { error } = JSON.parse(bytes.toString('utf8'))
    return typeof error === 'string' && /^[A-Za-z]{1,60}$/.test(error) ? error : undefined
  } catch { return undefined }
}

// One request. `deadline` is a point in time for a whole series of them: none may go on after it. To run into it says
// that the series takes too long, not that the server is down.
export async function jfetch(url, { deadline = Infinity, timeout = 15000, ...options } = {}) {
  const left = deadline - Date.now()
  const tooSlow = () => new HttpError(504, 'The home is too slow: the copy was not finished in the time one member gets', 'SyncTooSlow')
  if (left <= 0) throw tooSlow()
  try { return await request(url, { ...options, timeout: Math.min(timeout, left) }) } catch (error) {
    throw left < timeout && error.name === 'TimeoutError' ? tooSlow() : error
  }
}

// JSON by default; `raw` returns bytes. Every body is read with a size cap because the
// answering server may be hostile. `guard` pins the connection to public addresses.
async function request(url, { method, body, headers, token, raw, timeout, maxBytes, guard = false, redactError = false }) {
  const h = new Headers(headers)
  if (token) h.set('authorization', `Bearer ${token}`)
  let payload
  if (body !== undefined) {
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) payload = body
    else { payload = JSON.stringify(body); if (!h.has('content-type')) h.set('content-type', 'application/json') }
  }
  const verb = method ?? (body === undefined ? 'GET' : 'POST')
  const response = guard
    ? await guardedRequest(url, { method: verb, headers: h, payload, timeout })
    : await fetch(url, { method: verb, headers: h, body: payload, redirect: 'error', signal: AbortSignal.timeout(timeout) })
  const limit = maxBytes ?? (raw ? 64 * 1024 * 1024 : 16 * 1024 * 1024)
  if (Number(response.headers.get('content-length')) > limit) {
    if (guard) response.body?.destroy()
    else await response.body?.cancel().catch(() => {})
    throw answeredBy(new HttpError(413, 'Response too large'))
  }
  const bytes = await readCapped(response.body ?? [], limit)
  if (response.status === 429) {
    throw Object.assign(answeredBy(new HttpError(429, `${new URL(url).pathname}: HTTP 429, too many requests`, 'RateLimitExceeded')), { retryAfterMs: retryAfterMs(response.headers) })
  }
  if (raw) {
    if (!response.ok) throw answeredBy(new HttpError(response.status, `${new URL(url).pathname}: HTTP ${response.status}`, errorName(bytes)))
    return { bytes, headers: response.headers }
  }
  const text = bytes.toString('utf8')
  let data
  try { data = text ? JSON.parse(text) : undefined } catch { data = { message: text.slice(0, 200) } }
  if (!response.ok) {
    const status = `${new URL(url).pathname}: HTTP ${response.status}`
    if (redactError) throw answeredBy(new HttpError(response.status, status))
    throw answeredBy(new HttpError(response.status, `${status} ${logText(data?.error ?? '', 60)} ${logText(data?.message ?? '')}`.trim(), data?.error))
  }
  return data
}

// At-rest wrapping for the private keys the standby holds. The service refuses to start
// without ODP_STANDBY_KEY_SECRET (a long random value kept outside the data directory).
// An empty secret is accepted here only so tests can run without one.
export function wrapSecret(secret, plaintext) {
  if (!secret) return `plain:${plaintext}`
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', scryptSync(secret, salt, 32), iv)
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return `v1:${b64u(salt)}:${b64u(iv)}:${b64u(ct)}:${b64u(cipher.getAuthTag())}`
}
export function unwrapSecret(secret, stored) {
  if (stored.startsWith('plain:')) return stored.slice(6)
  if (!secret) throw new Error('ODP_STANDBY_KEY_SECRET is required to open the stored keys')
  const [, salt, iv, ct, tag] = stored.split(':')
  const tagBytes = Buffer.from(tag ?? '', 'base64url')
  if (tagBytes.length !== 16) throw new Error('The stored key has a bad authentication tag')
  const decipher = createDecipheriv('aes-256-gcm', scryptSync(secret, Buffer.from(salt, 'base64url'), 32), Buffer.from(iv, 'base64url'), { authTagLength: 16 })
  decipher.setAuthTag(tagBytes)
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8')
}

// Verify downloaded blob bytes against a CIDv1 raw/sha-256 identifier.
const b32 = 'abcdefghijklmnopqrstuvwxyz234567'
export function cidDigestHex(cid) {
  if (typeof cid !== 'string' || cid[0] !== 'b') return null
  let bits = 0, value = 0
  const out = []
  for (const ch of cid.slice(1)) {
    const index = b32.indexOf(ch)
    if (index < 0) return null
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) { out.push((value >> (bits - 8)) & 255); bits -= 8 }
  }
  const bytes = Buffer.from(out)
  if (bytes.length !== 36 || bytes[0] !== 1 || bytes[1] !== 0x55 || bytes[2] !== 0x12 || bytes[3] !== 0x20) return null
  return bytes.subarray(4).toString('hex')
}
export const blobMatchesCid = (cid, bytes) => cidDigestHex(cid) === sha256Hex(bytes)

// What an error from a request to the primary home says about the home. The ONE classification used by the poller
// (when an outage starts and ends) and by the takeover's own check.
//   down      a refused or reset connection, an unreachable address, a name that does not resolve, a timeout:
//             nothing answered
//   answered  the home sent an HTTP answer (a 500 included) or failed in its TLS handshake: something is running
//   unknown   anything else (a refused address, a PLC directory failure, a bug): says nothing about the home
const DOWN_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'EPIPE'])
const isTlsCode = code => /^(CERT_|ERR_TLS_|ERR_SSL_|DEPTH_ZERO_|UNABLE_TO_|SELF_SIGNED_)/.test(code)
export function classifyConnectionError(error) {
  if (!error || error.plcLookup) return { state: 'unknown' }
  if (error.answered) return { state: 'answered', status: error.status }
  const code = typeof error.code === 'string' ? error.code : (typeof error.cause?.code === 'string' ? error.cause.code : '')
  if (isTlsCode(code)) return { state: 'answered', tls: code }
  if (error.name === 'TimeoutError' || error.name === 'AbortError' || DOWN_CODES.has(code)) return { state: 'down', reason: error.name === 'TimeoutError' ? 'timeout' : (code || 'aborted') }
  // plain fetch (local test setups) reports a refused connection as a TypeError without a usable code
  if (error.name === 'TypeError' && !error.status) return { state: 'down', reason: 'connection failed' }
  return { state: 'unknown' }
}
// What the status answer says about the primary. Failed syncs are counted honestly, but the
// primary only counts as unreachable once a failure of the primary itself was seen.
export function primaryStatus(e) {
  return { reachable: e.primary_down_since == null, unreachableSince: e.primary_down_since, consecutiveFailures: e.fail_count, lastError: e.last_error }
}
// What the status answer and the operator's list say about the copy itself:
//   none         there is no copy yet
//   ok           the last check found the copy current
//   unconfirmed  the last check worked, but could not tell whether the member's public repository has moved
//   failed       the last check failed, whether or not the home answered: the copy is as old as `last_ok_at`
export function copyState(e) {
  if (e.last_synced_at == null) return 'none'
  if (e.fail_count > 0) return 'failed'
  return e.last_ok_at != null && e.last_ok_at >= e.last_checked_at ? 'ok' : 'unconfirmed'
}
// A recorded outage counts only while this standby went on seeing the home down. After a silence (the service was
// stopped, its disk was full so nothing could be saved) nobody knows whether the home was back in between, and an old
// mark would make an old copy look current. Then it counts as "not recorded", and the next failed poll starts anew.
export function recordedDownSince(e, now, pollSeconds = 60) {
  if (e.primary_down_since == null) return null
  const seenAt = e.primary_down_seen_at ?? e.last_checked_at ?? e.primary_down_since
  return now - seenAt > Math.max(2 * 3600 * 1000, 3 * pollSeconds * 1000) ? null : e.primary_down_since
}
// The recorded outage starts at the first failed connection or timeout and ends at any answer of the home. An error
// that says nothing about the home (the PLC directory, a bug) neither starts nor ends it.
export function nextPrimaryDownSince(error, e, now) {
  const { state } = classifyConnectionError(error)
  if (state === 'down') return e.primary_down_since ?? now
  if (state === 'answered') return null
  return e.primary_down_since
}
// Mark an error from the PLC directory so it is never counted as the primary being down.
export async function asPlcLookup(promise) {
  try { return await promise } catch (error) {
    if (error && typeof error === 'object') error.plcLookup = true
    throw error
  }
}

// The apps allowed to read a restored profile Space. The enrolling app is always in the
// list, so a member who shared with nobody never ends up with an empty list plus public
// reads (which the protocol reads as "any app may read").
export function takeoverAllowedApps(known, enrollingAppId, sharedAppIds) {
  const list = [...sharedAppIds.filter(id => known.has(id)).map(id => known.get(id)), known.get(enrollingAppId)]
  return [...new Set(list.filter(Boolean))]
}
// The member's email, as the app sends it at enrolment. Returns the cleaned address, or null for "none" (the
// field absent, null or empty). Anything else that is not a plain address is refused, and the address is never
// repeated in the error.
export const MEMBER_EMAIL_MAX = 254
export function checkMemberEmail(value) {
  if (value === undefined || value === null || value === '') return null
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > MEMBER_EMAIL_MAX || !/^[^\s@<>"',;()\\[\]:]{1,64}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(text)) {
    throw new HttpError(400, `memberEmail must be one plain email address of at most ${MEMBER_EMAIL_MAX} characters`, 'BadRequest')
  }
  return text
}
export function spacePolicy(allowedApps) {
  return { $type: 'com.atproto.memberspace.policy', publicRead: allowedApps.length > 0, publicWrite: false, allowedApps }
}
