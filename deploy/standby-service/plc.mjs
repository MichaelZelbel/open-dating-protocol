import { Secp256k1Keypair } from '@atproto/crypto'
import * as plcLib from '@did-plc/lib'
import { HttpError, jfetch } from './common.mjs'

const { Client, assureValidSig, createUpdateOp } = plcLib
const PLC_DOCUMENT_BYTES = 128 * 1024
const PLC_AUDIT_BYTES = 8 * 1024 * 1024

async function plcFetch(url, options = {}) {
  const timeout = AbortSignal.timeout(15000)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  const response = await fetch(url, { ...options, redirect: 'error', signal })
  if (!response.body) return response
  const limit = new URL(url).pathname.endsWith('/log/audit') ? PLC_AUDIT_BYTES : PLC_DOCUMENT_BYTES
  let bytes = 0
  const body = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      bytes += chunk.byteLength
      if (bytes > limit) throw new HttpError(502, 'The PLC response exceeds the standby size limit')
      controller.enqueue(chunk)
    },
  }))
  return new Response(body, { status: response.status, headers: response.headers })
}

export const plcClient = plcUrl => new Client(plcUrl, { fetch: plcFetch })
export const plcDocument = (plcUrl, did) => jfetch(`${plcUrl}/${did}`, { maxBytes: PLC_DOCUMENT_BYTES })
export const plcData = (plcUrl, did) => jfetch(`${plcUrl}/${did}/data`, { maxBytes: PLC_DOCUMENT_BYTES })

// The directory answers 404 or 410 for an identity that was deleted. Every other error is trouble with the directory and
// says nothing about the identity.
export const identityDeleted = error => error?.answered === true && (error.status === 404 || error.status === 410)
// Is the key of this standby still on the member's identity? A deleted identity has no keys any more.
export async function keyOnIdentity(plcUrl, { did, rotation_did }) {
  try { return (await plcData(plcUrl, did)).rotationKeys.includes(rotation_did) } catch (error) {
    if (identityDeleted(error)) return false
    throw new HttpError(502, 'The PLC directory did not answer; try again', 'PlcUnavailable')
  }
}

export function pdsEndpoint(doc) {
  const service = doc.service?.find(item => item.id.endsWith('#atproto_pds'))
  if (!service?.serviceEndpoint) throw new HttpError(502, 'The identity has no home server')
  return service.serviceEndpoint
}
export function kemKey(doc) {
  const method = doc.verificationMethod?.find(item => item.id.endsWith('#atproto_kem'))
  if (!method) throw new HttpError(502, 'The identity has no Spaces key agreement key')
  return `did:key:${method.publicKeyMultibase}`
}
export function handleOf(doc) {
  const aka = doc.alsoKnownAs?.find(item => item.startsWith('at://'))
  return aka ? aka.slice(5) : null
}

export async function keypairFromHex(hex) {
  return Secp256k1Keypair.import(Buffer.from(hex, 'hex'))
}
export async function newRotationKey() {
  const key = await Secp256k1Keypair.create({ exportable: true })
  return { keypair: key, did: key.did(), hex: Buffer.from(await key.export()).toString('hex') }
}

// Sign and submit one update operation with `signer` (a rotation key already in the
// document). `edit` receives the current data and returns the new data without `prev`.
export async function updatePlc(plcUrl, did, signer, edit) {
  const client = plcClient(plcUrl)
  const last = await client.getLastOp(did)
  if (Array.isArray(last?.rotationKeys) && last.rotationKeys.length > 5) throw new HttpError(502, 'The PLC operation has too many rotation keys')
  const op = await createUpdateOp(last, signer, edit)
  await client.sendOperation(did, op)
  return op
}

export const withRotationKeys = (data, rotationKeys) => ({ ...data, rotationKeys })

// Which allowed key signed an audit-log entry. Used to spot operations the standby made.
export async function signerOf(entry, candidateDidKeys) {
  try { return await assureValidSig(candidateDidKeys, entry.operation) } catch { return null }
}
