import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto'

// ECDH-ES on P-256 plus AES-256-GCM. The standby seals the new account password to the
// enrolling app's delivery key; apps seal opaque records (such as the intimate profile)
// to their own key before sending them here, so the standby can store but never read them.
const info = Buffer.from('odp-standby-seal-v1')

export function newDeliveryKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return { publicJwk: publicKey.export({ format: 'jwk' }), privateJwk: privateKey.export({ format: 'jwk' }) }
}
export function checkDeliveryKey(jwk) {
  if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || 'd' in jwk) throw new Error('A public P-256 delivery key is required')
  const clean = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }
  createPublicKey({ key: clean, format: 'jwk' })
  return clean
}
function derive(secret, salt) {
  return Buffer.from(hkdfSync('sha256', secret, salt, info, 32))
}
export function seal(publicJwk, plaintext, aad = '') {
  const recipient = createPublicKey({ key: checkDeliveryKey(publicJwk), format: 'jwk' })
  const ephemeral = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const secret = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipient })
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', derive(secret, salt), iv)
  cipher.setAAD(Buffer.from(aad))
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()])
  return {
    v: 1, aad, epk: ephemeral.publicKey.export({ format: 'jwk' }),
    salt: salt.toString('base64url'), iv: iv.toString('base64url'),
    ct: ct.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'),
  }
}
// `expectedAad` is the context the caller expects (for example the DID and the record name);
// a sealed object made for another context is refused even though its tag is valid.
export function open(privateJwk, sealed, expectedAad) {
  if (sealed?.v !== 1) throw new Error('Unknown sealed format')
  if (expectedAad !== undefined && sealed.aad !== expectedAad) throw new Error('The sealed object was made for a different context')
  const secret = diffieHellman({
    privateKey: createPrivateKey({ key: privateJwk, format: 'jwk' }),
    publicKey: createPublicKey({ key: sealed.epk, format: 'jwk' }),
  })
  const tag = Buffer.from(sealed.tag, 'base64url')
  if (tag.length !== 16) throw new Error('The sealed object has a bad authentication tag')
  const decipher = createDecipheriv('aes-256-gcm', derive(secret, Buffer.from(sealed.salt, 'base64url')), Buffer.from(sealed.iv, 'base64url'), { authTagLength: 16 })
  decipher.setAAD(Buffer.from(sealed.aad ?? ''))
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(Buffer.from(sealed.ct, 'base64url')), decipher.final()])
}
