import { Secp256k1Keypair } from '@atproto/crypto'
import * as plcLib from '@did-plc/lib'
import { HttpError, jfetch } from './common.mjs'

const { Client, assureValidSig, createUpdateOp } = plcLib

export const plcClient = plcUrl => new Client(plcUrl)
export const plcDocument = (plcUrl, did) => jfetch(`${plcUrl}/${did}`)
export const plcData = (plcUrl, did) => jfetch(`${plcUrl}/${did}/data`)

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
  const op = await createUpdateOp(last, signer, edit)
  await client.sendOperation(did, op)
  return op
}

export const withRotationKeys = (data, rotationKeys) => ({ ...data, rotationKeys })

// Which allowed key signed an audit-log entry. Used to spot operations the standby made.
export async function signerOf(entry, candidateDidKeys) {
  try { return await assureValidSig(candidateDidKeys, entry.operation) } catch { return null }
}
