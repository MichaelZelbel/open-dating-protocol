// The two identity libraries are loaded only when a step signs something, so planning, exporting and
// verifying work, and the unit tests run, without installing them.
const parseHex = hex => {
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('The recovery key must be 64 hex characters (a 32-byte private key)')
  return Buffer.from(hex, 'hex')
}

const PLC_DOCUMENT_BYTES = 128 * 1024
async function plcFetch(url, options = {}) {
  const timeout = AbortSignal.timeout(15000)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  const response = await fetch(url, { ...options, redirect: 'error', signal })
  if (!response.body) return response
  let bytes = 0
  const body = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      bytes += chunk.byteLength
      if (bytes > PLC_DOCUMENT_BYTES) throw new Error('The PLC response exceeds the migration size limit')
      controller.enqueue(chunk)
    },
  }))
  return new Response(body, { status: response.status, headers: response.headers })
}

/** The user's independent rotation key. `type` is the curve it was made with. */
export async function signerFromHex(hex, type = 'k256') {
  const { P256Keypair, Secp256k1Keypair } = await import('@atproto/crypto')
  if (type === 'p256') return P256Keypair.import(parseHex(hex))
  if (type === 'k256') return Secp256k1Keypair.import(parseHex(hex))
  throw new Error('The recovery key type must be k256 or p256')
}

export async function plcDocument(plcUrl, did) {
  const response = await plcFetch(`${plcUrl}/${did}`)
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`PLC ${did}: HTTP ${response.status}`)
  }
  return response.json()
}

export function pdsEndpoint(document) {
  const service = document.service?.find(item => item.id.endsWith('#atproto_pds'))
  if (!service?.serviceEndpoint) throw new Error('The identity has no home server')
  return service.serviceEndpoint
}

/** Sign and submit one update operation with `signer`. `edit` gets the current data and returns the new data. */
export async function updatePlc(plcUrl, did, signer, edit) {
  const plcLib = await import('@did-plc/lib')
  const client = new plcLib.Client(plcUrl, { fetch: plcFetch })
  const last = await client.getLastOp(did)
  if (Array.isArray(last?.rotationKeys) && last.rotationKeys.length > 5) throw new Error('The PLC operation has too many rotation keys')
  const operation = await plcLib.createUpdateOp(last, signer, edit)
  await client.sendOperation(did, operation)
  return operation
}
