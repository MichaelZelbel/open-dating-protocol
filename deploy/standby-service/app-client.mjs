import { createPublicKey, verify } from 'node:crypto'
import * as plcLib from '@did-plc/lib'
import { HttpError, jfetch, stable } from './common.mjs'
import { plcClient, plcData, signerOf, updatePlc } from './plc.mjs'
import { newDeliveryKey, open, seal } from './seal.mjs'

// Reference client for the dating app that enrols members. Everything here runs on the
// app's server: the member's recovery key and PDS password never go to the standby.
// An app in another language can follow the same HTTP calls (docs/STANDBY-HOME.md).
const { createUpdateOp } = plcLib
export { newDeliveryKey, open, seal }

export const standbyCall = (svc, method, path, body) =>
  jfetch(`${svc.url}/v1/standby${path}`, { method, body, token: svc.token, timeout: 120000 })

// `memberEmail` is optional (an older app sends none): the address the member signs in with at the standby after a takeover.
export const beginEnrollment = (svc, { did, recoveryKey, deliveryPublicJwk, sharedAppIds, memberEmail }) =>
  standbyCall(svc, 'POST', '/enrollments/begin', { did, recoveryKey, deliveryKey: deliveryPublicJwk, sharedAppIds, ...(memberEmail ? { memberEmail } : {}) })

// Add the standby's key at the lowest rank, optionally replacing keys (a switch). The
// member's recovery key signs, and must already be a rotation key.
export async function addStandbyKey({ plcUrl, did, recoveryKeypair, standbyKey, replace = [] }) {
  return updatePlc(plcUrl, did, recoveryKeypair, data => {
    if (!data.rotationKeys.includes(recoveryKeypair.did())) throw new Error('The recovery key is not a rotation key')
    const kept = data.rotationKeys.filter(key => !replace.includes(key) && key !== standbyKey)
    // PLC allows five rotation keys and a takeover adds the new home's own, so enrollment leaves one free.
    if (kept.length + 1 > 4) throw new Error('A PLC entry holds at most five rotation keys; one stays free for a takeover')
    return { ...data, rotationKeys: [...kept, standbyKey] }
  })
}
export async function removeKey({ plcUrl, did, recoveryKeypair, key }) {
  return updatePlc(plcUrl, did, recoveryKeypair, data => ({ ...data, rotationKeys: data.rotationKeys.filter(k => k !== key) }))
}

export const completeEnrollment = (svc, did) => standbyCall(svc, 'POST', `/enrollments/${did}/complete`, {})
export const enrollmentStatus = (svc, did) => standbyCall(svc, 'GET', `/enrollments/${did}`)
export const syncNow = (svc, did) => standbyCall(svc, 'POST', `/enrollments/${did}/sync`, {})
export const setSharedApps = (svc, did, sharedAppIds) => standbyCall(svc, 'PUT', `/enrollments/${did}/settings`, { sharedAppIds })
// Replaces the stored email address; null removes it.
export const setMemberEmail = (svc, did, memberEmail) => standbyCall(svc, 'PUT', `/enrollments/${did}/settings`, { memberEmail })
export const removeEnrollment = (svc, did) => standbyCall(svc, 'POST', `/enrollments/${did}/remove`, {})

// Store a record the standby must not be able to read. `ownKeyPublicJwk` is a key only
// the app holds; the standby stores ciphertext and hands it back after a takeover.
export const putSealed = (svc, did, name, ownKeyPublicJwk, bytes) =>
  standbyCall(svc, 'PUT', `/enrollments/${did}/sealed/${name}`, { sealed: seal(ownKeyPublicJwk, Buffer.from(bytes), `${did}/${name}`) })

// Fetch what a takeover produced. `deliveryPrivateJwk` is the private half of the
// delivery key given at enrollment. `sealedOpenKeys` maps a sealed record name to the
// private key that opens it.
export async function fetchTakeover(svc, did, deliveryPrivateJwk, sealedOpenKeys = {}) {
  const result = await standbyCall(svc, 'GET', `/enrollments/${did}/takeover`)
  const credentials = JSON.parse(open(deliveryPrivateJwk, result.sealedCredentials, did).toString())
  const sealed = {}
  for (const [name, value] of Object.entries(result.sealed ?? {})) {
    if (sealedOpenKeys[name]) sealed[name] = open(sealedOpenKeys[name], value, `${did}/${name}`)
  }
  return { ...result, sealedCredentials: undefined, credentials, sealed }
}
// The standby then deletes its copy. While the operator has skipped the chats (`chats.skipped` in the takeover) it
// refuses with ChatsNotRestored, because its copy is the last one. `giveUpChats` deletes them for good.
export const acknowledgeTakeover = (svc, did, { giveUpChats = false } = {}) =>
  standbyCall(svc, 'POST', `/enrollments/${did}/takeover/ack`, giveUpChats ? { giveUpChats: true } : {})

// Check the deletion receipt. `standbyClientId` is the client ID the app already trusts for
// this standby (from `begin` or `/config`), never a value taken from the receipt itself;
// `did` is the identity the app just asked to remove.
export async function verifyDeletionReceipt({ receipt, signature, kid }, { standbyClientId, did, standbyPds }) {
  if (receipt.did !== did || (standbyPds && receipt.standby !== standbyPds)) throw new HttpError(400, 'The receipt is for a different identity or standby')
  const metadata = await jfetch(standbyClientId)
  const jwk = metadata.jwks.keys.find(key => key.kid === kid)
  if (!jwk) throw new HttpError(400, 'The receipt was not signed with a key the standby publishes')
  const ok = verify('sha256', Buffer.from(stable(receipt)), { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))
  if (!ok) throw new HttpError(400, 'The deletion receipt signature is invalid')
  return receipt
}

// Compare a copy with the member's own records. Both sides hash canonical JSON.
export { contentDigest } from './common.mjs'

// Operations on the PLC entry made after `since` and signed by `standbyKey`. A well-run
// app looks at this regularly and only expects entries after it announced a takeover.
export async function standbyOperations({ plcUrl, did, standbyKey, since = 0 }) {
  const log = await plcClient(plcUrl).getAuditableLog(did)
  const found = []
  for (const entry of log) {
    if (Date.parse(entry.createdAt) < since) continue
    if (await signerOf(entry, [standbyKey]) === standbyKey) found.push(entry)
  }
  return found
}

// Undo a standby operation within PLC's 72-hour window: sign a competing operation
// with a higher-ranked key that continues from the entry before the unwanted one.
export async function overrideFrom({ plcUrl, did, recoveryKeypair, unwantedCid }) {
  const client = plcClient(plcUrl)
  const log = await client.getAuditableLog(did)
  const index = log.findIndex(entry => entry.cid === unwantedCid)
  if (index < 1) throw new Error('That operation is not in the log, or it is the first one')
  const op = await createUpdateOp(log[index - 1].operation, recoveryKeypair, data => ({ ...data }))
  await client.sendOperation(did, op)
  return op
}
export { plcData }
