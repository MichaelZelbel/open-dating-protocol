import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto'
import dns from 'node:dns/promises'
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
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(address, prefix, 'ipv4')
for (const [address, prefix] of [['2001:db8::', 32], ['2001::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['::1', 128]]) {
  blocked.addSubnet(address, prefix, 'ipv6')
}

// The primary PDS URL comes from a DID document that its owner controls. Without this
// check a member could point the standby at an internal address. The lab sets
// ODP_ALLOW_LOCAL_PLC=true because every name there is a private test name.
export async function assertPublicHttps(urlText, allowLocal = false) {
  const url = new URL(urlText)
  if (url.protocol !== 'https:' || url.username || url.password) throw new HttpError(400, 'The primary home must be an HTTPS address')
  if (allowLocal) return url.origin
  const addresses = net.isIP(url.hostname)
    ? [{ address: url.hostname, family: net.isIP(url.hostname) }]
    : await dns.lookup(url.hostname, { all: true })
  if (!addresses.length || addresses.some(a => blocked.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4'))) {
    throw new HttpError(400, 'The primary home resolves to a non-public address')
  }
  return url.origin
}

export async function jfetch(url, { method, body, headers, token, raw, timeout = 15000, maxBytes = 64 * 1024 * 1024 } = {}) {
  const h = new Headers(headers)
  if (token) h.set('authorization', `Bearer ${token}`)
  let payload
  if (body !== undefined) {
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) payload = body
    else { payload = JSON.stringify(body); if (!h.has('content-type')) h.set('content-type', 'application/json') }
  }
  const response = await fetch(url, {
    method: method ?? (body === undefined ? 'GET' : 'POST'), headers: h, body: payload,
    redirect: 'error', signal: AbortSignal.timeout(timeout),
  })
  if (raw) {
    if (!response.ok) throw new HttpError(response.status, `${new URL(url).pathname}: HTTP ${response.status}`)
    // The sender may be hostile: refuse a declared size over the cap and stop reading at the cap.
    if (Number(response.headers.get('content-length')) > maxBytes) throw new HttpError(413, 'Response too large')
    const parts = []
    let size = 0
    for await (const part of response.body) {
      size += part.length
      if (size > maxBytes) throw new HttpError(413, 'Response too large')
      parts.push(part)
    }
    return { bytes: Buffer.concat(parts), headers: response.headers }
  }
  const text = await response.text()
  let data
  try { data = text ? JSON.parse(text) : undefined } catch { data = { message: text.slice(0, 200) } }
  if (!response.ok) {
    throw new HttpError(response.status, `${new URL(url).pathname}: HTTP ${response.status} ${data?.error ?? ''} ${data?.message ?? ''}`.trim(), data?.error)
  }
  return data
}

// At-rest wrapping for the private keys the standby holds. Optional but recommended: set
// ODP_STANDBY_KEY_SECRET to a long random value kept outside the data directory.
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
  const decipher = createDecipheriv('aes-256-gcm', scryptSync(secret, Buffer.from(salt, 'base64url'), 32), Buffer.from(iv, 'base64url'))
  decipher.setAuthTag(Buffer.from(tag, 'base64url'))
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
