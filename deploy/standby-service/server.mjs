import { createPrivateKey, sign } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { HttpError, appIdPattern, checkMemberEmail, didPattern, assertPublicHttps, copyState, jfetch, primaryStatus, stable, wrapSecret } from './common.mjs'
import { loadConfig } from './config.mjs'
import { handleOf, keyOnIdentity, newRotationKey, pdsEndpoint, plcData, plcDocument } from './plc.mjs'
import { checkDeliveryKey } from './seal.mjs'
import { chatSpace, clientMetadata, clientMetadataUrl, openReader, ownerSpace } from './space-read.mjs'
import { chatsWaiting, currentCopyPath, destroyCopy, openStore, readAllSealed, readCopy, removeChats, sealedNames, writeSealedFile } from './store.mjs'
import { startPolling, syncEnrollment, withLock } from './sync.mjs'

const PENDING_TTL_MS = 24 * 3600 * 1000
const SEALED_MAX = 256 * 1024
const SEALED_LIMIT = 8
const keyPattern = /^did:key:z[1-9A-HJ-NP-Za-km-z]{20,120}$/

export function createService(config = loadConfig()) {
  const store = openStore(config.dataDir)
  const ctx = { config, store }
  const clientId = clientMetadataUrl(config.accountsOrigin)

  const requireApp = req => {
    const header = req.headers.authorization ?? ''
    const appId = header.startsWith('Bearer ') ? store.app(header.slice(7)) : null
    if (!appId) throw new HttpError(401, 'A registered app token is required', 'Unauthorized')
    return appId
  }
  const owned = (req, did) => {
    const appId = requireApp(req)
    if (!didPattern.test(did)) throw new HttpError(400, 'Invalid identity', 'BadRequest')
    const e = store.get(did)
    // The same answer for "missing" and "someone else's" so an app cannot probe for members.
    if (!e || e.app_id !== appId) throw new HttpError(404, 'No enrollment for this identity', 'NotEnrolled')
    return e
  }
  // An enrolment goes only after its copy is gone, so when the disk refuses, the app can send the same call again.
  const deleteCopy = did => {
    try { return destroyCopy(store.dir(did)) } catch (error) {
      console.error(`standby could not delete a copy: ${error.message}`)
      throw new HttpError(503, 'The copy could not be deleted. The enrollment and the copy are still there. The operator has to check who owns the files in the data folder of the standby; then send the same call again.', 'DeleteFailed')
    }
  }
  async function statusOf(e) {
    const manifestOf = () => { try { return readCopy(store.dir(e.did)).manifest } catch { return null } }
    return {
      did: e.did, status: e.status, standbyPds: config.publicPds, standbyClientId: clientId,
      rotationKey: e.rotation_did, keyInPlc: await keyOnIdentity(config.plcUrl, e).catch(() => null),
      enrolledAt: e.activated_at, lastSyncedAt: e.last_synced_at, lastCheckedAt: e.last_checked_at, spaceRev: e.last_rev,
      copy: { records: e.record_count, blobs: e.blob_count, bytes: e.byte_count, digest: e.digest, collections: manifestOf()?.records?.map(r => `${r.collection}/${r.rkey}`), state: copyState(e), confirmedAt: e.last_ok_at },
      // The member's email is never in a status answer, only whether the takeover will use one. `chat.state`: `ok` the
      // chat Space is copied completely, `none` no chat Space this backup can read, `failed` the last attempt failed
      // (`records` and `digest` then still describe the last complete copy), `null` not tried yet.
      memberEmail: Boolean(e.member_email),
      chat: { state: e.chat_state ?? null, records: e.chat_records ?? 0, digest: e.chat_digest ?? null, rev: e.chat_rev ?? null, syncedAt: e.chat_synced_at ?? null, checkedAt: e.chat_checked_at ?? null, error: e.chat_error ?? null },
      sealed: (() => { try { return sealedNames(store.dir(e.did)) } catch { return [] } })(),
      primary: primaryStatus(e),
    }
  }
  function signReceipt(payload) {
    const key = createPrivateKey({ key: config.attestationKey.privateJwk, format: 'jwk' })
    const signature = sign('sha256', Buffer.from(stable(payload)), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')
    return { receipt: payload, signature, kid: config.attestationKey.kid, verifyWith: clientId }
  }

  async function begin(appId, input) {
    const { did, recoveryKey, deliveryKey, sharedAppIds = [] } = input ?? {}
    // Optional: an older app sends none, and the takeover then invents an address as before.
    const memberEmail = checkMemberEmail(input?.memberEmail)
    if (!didPattern.test(did ?? '') || !keyPattern.test(recoveryKey ?? '')) throw new HttpError(400, 'did and recoveryKey are required', 'BadRequest')
    if (!Array.isArray(sharedAppIds) || sharedAppIds.length > 32 || sharedAppIds.some(id => !appIdPattern.test(id))) throw new HttpError(400, 'Invalid sharedAppIds', 'BadRequest')
    let delivery
    try { delivery = checkDeliveryKey(deliveryKey) } catch (error) { throw new HttpError(400, error.message, 'BadRequest') }
    const existing = store.get(did)
    if (existing && !(existing.status === 'pending' && existing.app_id === appId)) throw new HttpError(409, 'This identity already has a standby enrollment here', 'AlreadyEnrolled')
    const doc = await plcDocument(config.plcUrl, did)
    const data = await plcData(config.plcUrl, did)
    const primaryPds = pdsEndpoint(doc)
    if (!data.rotationKeys.includes(recoveryKey)) throw new HttpError(400, 'recoveryKey is not a rotation key of this identity', 'BadRecoveryKey')
    const registry = (await jfetch(`${config.accountsOrigin}/v1/apps`)).apps
    if (!registry.some(app => app.id === appId)) throw new HttpError(409, 'This app is not registered at this home', 'AppNotRegistered')
    const rotation = await newRotationKey()
    await withLock(did, async () => {
    // The authoritative test: another call may have changed this row while the checks above ran.
    const current = store.get(did)
    if (current && !(current.status === 'pending' && current.app_id === appId)) throw new HttpError(409, 'This identity already has a standby enrollment here', 'AlreadyEnrolled')
    if (current) { deleteCopy(did); store.remove(did) }
    store.insert({
      did, app_id: appId, status: 'pending', rotation_key: wrapSecret(config.keySecret, rotation.hex), rotation_did: rotation.did,
      recovery_key: recoveryKey, delivery_jwk: JSON.stringify(delivery), shared_apps: JSON.stringify(sharedAppIds),
      member_email: memberEmail ? wrapSecret(config.keySecret, memberEmail) : null,
      handle: handleOf(doc), primary_pds: primaryPds, created_at: Date.now(),
    })
    })
    return {
      did, rotationKey: rotation.did, standbyClientId: clientId, standbyPds: config.publicPds,
      expiresAt: Date.now() + PENDING_TTL_MS, space: ownerSpace(did),
      next: 'Add rotationKey after your recovery key on the PLC entry, allow standbyClientId in the Space policy, then call complete.',
    }
  }

  async function complete(e) {
    if (e.status === 'active') return statusOf(e)
    if (e.status !== 'pending') throw new HttpError(409, `Enrollment is ${e.status}`, 'BadState')
    const data = await plcData(config.plcUrl, e.did)
    const mine = data.rotationKeys.indexOf(e.rotation_did)
    const theirs = data.rotationKeys.indexOf(e.recovery_key)
    if (mine < 0) throw new HttpError(409, 'The standby rotation key is not on the PLC entry yet', 'KeyNotInPlc')
    if (theirs < 0 || theirs > mine) throw new HttpError(409, 'The standby key must rank below the member recovery key', 'WrongRank')
    // PLC allows five rotation keys and a takeover adds this home's own key, so one must stay free.
    if (data.rotationKeys.length > 4) throw new HttpError(409, 'The PLC entry has no room left for a takeover; remove an unused rotation key first', 'NoKeyHeadroom')
    try { await syncEnrollment(ctx, e, { force: true, allowPending: true, activate: true }) } catch (error) {
      if (error.code === 'SyncBusy') throw error
      if (error.code === 'NotAllowedReader') throw new HttpError(409, `Allow ${clientId} in the Space policy first`, 'NotAllowedReader')
      throw new HttpError(502, `First copy failed: ${error.message}`, 'FirstSyncFailed')
    }
    const fresh = store.get(e.did)
    if (fresh?.status !== 'active') throw new HttpError(409, 'The enrollment did not become active (it expired, was replaced, or the identity already lives here)', 'NotActive')
    return statusOf(fresh)
  }

  async function remove(e) {
    if (e.status === 'taken-over' || e.status === 'takeover-running') throw new HttpError(409, 'A takeover is in progress or complete', 'BadState')
    if (await keyOnIdentity(config.plcUrl, e)) throw new HttpError(409, 'Remove the standby rotation key from the PLC entry first', 'KeyStillInPlc')
    // The chat Space too: a backup that is deleted must not stay named in its policy.
    try {
      const doc = await plcDocument(config.plcUrl, e.did)
      await openReader({ pds: await assertPublicHttps(pdsEndpoint(doc), config.allowLocal), did: e.did, space: chatSpace(e.did), key: config.attestationKey, clientId, guard: !config.allowLocal })
      throw new HttpError(409, `Remove ${clientId} from the chat Space policy first`, 'StillAllowedReader')
    } catch (error) {
      if (error instanceof HttpError && error.code === 'StillAllowedReader') throw error
      // Refused (no chat Space, or not named) or the home unreachable: nothing to hold back on.
    }
    let readerAccess = 'removed'
    try {
      const doc = await plcDocument(config.plcUrl, e.did)
      await openReader({ pds: await assertPublicHttps(pdsEndpoint(doc), config.allowLocal), did: e.did, space: ownerSpace(e.did), key: config.attestationKey, clientId, guard: !config.allowLocal })
      throw new HttpError(409, `Remove ${clientId} from the Space policy first`, 'StillAllowedReader')
    } catch (error) {
      if (error instanceof HttpError && error.code === 'StillAllowedReader') throw error
      if (error.code !== 'NotAllowedReader') readerAccess = 'unverified-primary-unreachable'
    }
    const deleted = deleteCopy(e.did)
    store.remove(e.did)
    store.recordRemoval(e.did)
    return signReceipt({ did: e.did, removedAt: new Date().toISOString(), standby: config.publicPds, deleted, keyRemovedFromPlc: true, readerAccess })
  }

  // Runs under the member's lock, so it cannot meet a sync swapping the copy directory.
  function sealedRecord(req, did, name, body) {
    const e = store.get(did)
    if (!e || e.status !== 'active') throw new HttpError(409, `Enrollment is ${e?.status ?? 'missing'}`, 'BadState')
    const dir = currentCopyPath(store.dir(did))
    const file = path.join(dir, 'sealed', `${name}.json`)
    if (req.method === 'PUT') {
      if (body.sealed?.v !== 1 || JSON.stringify(body.sealed).length > SEALED_MAX) throw new HttpError(400, 'A sealed object under 256 KiB is required', 'BadRequest')
      if (!fs.existsSync(dir)) throw new HttpError(409, 'There is no copy yet', 'NoCopy')
      if (!fs.existsSync(file) && sealedNames(dir).length >= SEALED_LIMIT) throw new HttpError(409, `At most ${SEALED_LIMIT} sealed records per member`, 'TooMany')
      writeSealedFile(file, body.sealed)
      return { name, stored: true }
    }
    if (req.method === 'GET') {
      if (!fs.existsSync(file)) throw new HttpError(404, 'No such sealed record', 'NotFound')
      return { name, sealed: JSON.parse(fs.readFileSync(file, 'utf8')) }
    }
    if (req.method === 'DELETE') { fs.rmSync(file, { force: true }); return { name, deleted: true } }
    throw new HttpError(405, 'Method not allowed', 'BadMethod')
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1')
    const p = url.pathname
    if (req.method === 'GET' && p === '/v1/standby/client-metadata.json') return [200, clientMetadata(config.accountsOrigin, `${config.homeName} standby`, config.attestationKey.publicJwk)]
    if (req.method === 'GET' && p === '/v1/standby/health') {
      try { store.checkWritable() } catch (error) {
        console.error(`standby cannot write to its data folder: ${error.message}`)
        throw new HttpError(503, 'The standby cannot write to its data folder, so it takes no enrollments and saves no copies. The operator has to give the folder and everything in it to the user the service runs as, then restart the service.', 'NotWritable')
      }
      return [200, { ok: true }]
    }
    if (req.method === 'GET' && p === '/v1/standby/config') {
      return [200, { protocol: 1, homeName: config.homeName, standbyPds: config.publicPds, clientId, pollSeconds: config.pollSeconds }]
    }
    let body = {}
    if (req.method === 'POST' || req.method === 'PUT') {
      const chunks = []
      let size = 0
      for await (const chunk of req) { size += chunk.length; if (size > SEALED_MAX + 4096) throw new HttpError(413, 'Request too large', 'TooLarge'); chunks.push(chunk) }
      const text = Buffer.concat(chunks).toString('utf8')
      try { body = text ? JSON.parse(text) : {} } catch { throw new HttpError(400, 'Invalid JSON', 'BadRequest') }
    }
    if (req.method === 'POST' && p === '/v1/standby/enrollments/begin') return [200, await begin(requireApp(req), body)]
    const m = /^\/v1\/standby\/enrollments\/(did:plc:[a-z2-7]{24})(?:\/([a-z-]+)(?:\/([a-z0-9-]{1,64}))?)?$/.exec(p)
    if (!m) throw new HttpError(404, 'Not found', 'NotFound')
    const [, did, action, name] = m
    const e = owned(req, did)
    if (!action && req.method === 'GET') return [200, await statusOf(e)]
    if (action === 'complete' && req.method === 'POST') return [200, await complete(e)]
    if (action === 'sync' && req.method === 'POST') {
      if (e.status !== 'active') throw new HttpError(409, `Enrollment is ${e.status}`, 'BadState')
      try { await syncEnrollment(ctx, e) } catch (error) {
        if (error.code === 'SyncBusy') throw error
        if (error.code !== 'NotAllowedReader') throw new HttpError(502, error.message, 'SyncFailed')
      }
      return [200, await statusOf(store.get(did))]
    }
    if (action === 'settings' && req.method === 'PUT') {
      const patch = {}
      if (body.sharedAppIds !== undefined || !('memberEmail' in body || body.dropChats === true)) {
        const ids = body.sharedAppIds
        if (!Array.isArray(ids) || ids.length > 32 || ids.some(id => !appIdPattern.test(id))) throw new HttpError(400, 'Invalid sharedAppIds', 'BadRequest')
        patch.shared_apps = JSON.stringify(ids)
      }
      // A later call replaces the stored address; null or an empty string removes it.
      if ('memberEmail' in body) {
        const email = checkMemberEmail(body.memberEmail)
        patch.member_email = email ? wrapSecret(config.keySecret, email) : null
      }
      // `dropChats: true` deletes the chat copy alone (the app first removes the backup from the chat Space policy).
      if (body.dropChats === true) {
        await withLock(did, async () => {
          removeChats(store.dir(did))
          store.update(did, { chat_state: 'none', chat_rev: null, chat_records: 0, chat_digest: null, chat_synced_at: null, chat_error: null })
        })
      }
      if (Object.keys(patch).length) store.update(did, patch)
      return [200, await statusOf(store.get(did))]
    }
    if (action === 'sealed' && name) return [200, await withLock(did, () => sealedRecord(req, did, name, body))]
    if (action === 'remove' && req.method === 'POST') return [200, await withLock(did, () => remove(store.get(did) ?? e))]
    if (action === 'takeover' && !name && req.method === 'GET') {
      if (e.status !== 'taken-over') throw new HttpError(409, 'No completed takeover for this identity', 'NotTakenOver')
      const result = JSON.parse(e.takeover_result)
      const dir = store.dir(did)
      const { sealed, unreadable } = readAllSealed(dir)
      return [200, { ...result, sealed, ...(Object.keys(unreadable).length ? { sealedUnreadable: unreadable } : {}) }]
    }
    if (action === 'takeover' && name === 'ack' && req.method === 'POST') {
      if (e.status !== 'taken-over') throw new HttpError(409, 'No completed takeover for this identity', 'NotTakenOver')
      return [200, await withLock(did, async () => {
        // An app that does not know `giveUpChats` sends nothing and is refused: the copy here is the last one.
        if (body?.giveUpChats !== true && chatsWaiting(store.get(did) ?? e, store.dir(did))) {
          throw new HttpError(409, 'The chats have not been restored yet, so this copy is the only one left. The operator can still restore them. Send {"giveUpChats": true} to delete them for good.', 'ChatsNotRestored')
        }
        const deleted = deleteCopy(did)
        store.remove(did)
        store.recordRemoval(did)
        return { acknowledged: true, deleted }
      })]
    }
    throw new HttpError(404, 'Not found', 'NotFound')
  }

  const server = http.createServer(async (req, res) => {
    try {
      const [status, payload] = await route(req, res)
      const text = JSON.stringify(payload)
      res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store' })
      res.end(text)
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      if (status === 500) console.error('standby request failed', error)
      const text = JSON.stringify({ error: error.code ?? 'Error', message: status === 500 ? 'Internal error' : error.message })
      res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
      res.end(text)
    }
  })
  const expirePending = () => {
    for (const e of store.all('pending')) {
      if (Date.now() - e.created_at > PENDING_TTL_MS) {
        withLock(e.did, async () => {
          const now = store.get(e.did)
          if (now?.status === 'pending' && Date.now() - now.created_at > PENDING_TTL_MS) { destroyCopy(store.dir(e.did)); store.remove(e.did) }
        }).catch(() => {})
      }
    }
  }
  return {
    ctx, server,
    listen: () => new Promise(resolve => server.listen(config.port, '127.0.0.1', () => {
      startPolling(ctx)
      expirePending()
      setInterval(expirePending, 3600 * 1000).unref()
      resolve()
    })),
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('standby-service/server.mjs')) {
  const service = createService()
  await service.listen()
  console.log(`ODP standby service listening on loopback ${service.ctx.config.port}`)
}
