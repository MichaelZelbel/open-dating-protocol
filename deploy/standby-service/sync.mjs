import fs from 'node:fs'
import path from 'node:path'
import { asPlcLookup, assertPublicHttps, blobMatchesCid, contentDigest, jfetch, nextPrimaryDownSince } from './common.mjs'
import { kemKey, pdsEndpoint, plcDocument } from './plc.mjs'
import { chatSpace, clientMetadataUrl, openReader, ownerSpace } from './space-read.mjs'
import { readChats, readCopy, removeChats, writeChats, writeCopy } from './store.mjs'

const MAX_BLOB_BYTES = 64 * 1024 * 1024
const MAX_REPO_BYTES = 64 * 1024 * 1024
const MAX_RECORDS = 2000
const MAX_BLOBS = 100
const MAX_TOTAL_BYTES = 256 * 1024 * 1024
const MAX_RECORD_BYTES = 16 * 1024 * 1024
// A chat Space grows with every message: tens of thousands of records, paged 100 at a time, and well beyond the
// profile's limits. Past these the copy fails visibly (state `failed`) instead of being cut short.
const MAX_CHAT_RECORDS = 50000
const MAX_CHAT_PAGES = 2000
const MAX_CHAT_BYTES = 192 * 1024 * 1024


// The copy also holds the member's public repository (repo.car), so an unchanged Space revision alone does not
// make it current. A cheap request for the public repository's latest revision settles it:
//   current  the revision is the one the copy holds
//   moved    it differs: a full sync fetches the new repository
//   none     the home has no public repository for this account and the copy never held one (a 4xx answer)
//   unknown  it could not be read (a failed connection, a 5xx, or no repository although the copy has one):
//            the copy is not confirmed current on that basis
export async function publicRepoState(pds, did, e, { guard = false } = {}) {
  let latest
  try {
    latest = await jfetch(`${pds}/xrpc/com.atproto.sync.getLatestCommit?${new URLSearchParams({ did })}`, { guard })
  } catch (error) {
    const clientError = error.answered && error.status >= 400 && error.status < 500
    return clientError && !e.last_repo_rev ? 'none' : 'unknown'
  }
  if (typeof latest?.rev !== 'string') return 'unknown'
  return latest.rev === e.last_repo_rev ? 'current' : 'moved'
}
// Only a state that says the copy matches the home moves the "confirmed current" time (last_ok_at) forward.
export const confirmedPatch = (state, now) => (state === 'current' || state === 'none' ? { last_ok_at: now } : {})

// One task at a time per member inside this process, so a poll can never write a copy
// back after a removal or acknowledgement deleted it.
const queues = new Map()
export function withLock(did, task) {
  const run = (queues.get(did) ?? Promise.resolve()).catch(() => {}).then(task)
  queues.set(did, run)
  run.finally(() => { if (queues.get(did) === run) queues.delete(did) }).catch(() => {})
  return run
}

// Bring one member's copy up to date. A cheap check of the Space's commit revision comes
// first; records and blobs are fetched only when it moved (or when forced). `allowPending`
// is for the first copy during enrollment; every other caller needs an active enrollment.
export function syncEnrollment(ctx, enrollment, { force = false, allowPending = false, activate = false } = {}) {
  return withLock(enrollment.did, () => syncLocked(ctx, enrollment.did, { force, allowPending, activate }))
}

// The profile copy first, exactly as before; the chat copy after it. A failing chat copy never fails or delays the
// profile copy: it is recorded in the chat_* columns and shown in the status.
async function syncLocked(ctx, did, options) {
  const found = {}
  let result
  try { result = await syncProfileLocked(ctx, did, options, found) } catch (error) {
    // A profile-only fault must not leave the chat status looking current: the chat copy is still tried.
    if (found.doc && !options.activate) await syncChatsLocked(ctx, did, { ...found, force: options.force }).catch(() => {})
    throw error
  }
  if (result?.skipped || !found.doc) return result
  const chats = await syncChatsLocked(ctx, did, { ...found, force: options.force })
  return { ...result, chats }
}

// Copy the member's chat Space when this backup is allowed to read it. The copy is replaced only by a complete read
// of one revision: the Space's revision is read before and after the records, and a Space that changed meanwhile is
// read again (three tries) rather than copied half-way. Records are copied exactly as the home holds them. Nothing
// from a record is ever written to a log, an error or a status; messages here name counts and limits only.
export async function syncChatsLocked(ctx, did, { doc, pds, force }) {
  const { config, store } = ctx
  const e = store.get(did)
  if (!e || e.status !== 'active') return { skipped: true }
  const now = Date.now()
  const dir = store.dir(did)
  const guard = !config.allowLocal
  const had = e.chat_state === 'ok'
  const fail = message => {
    store.update(did, { chat_state: 'failed', chat_checked_at: now, chat_error: message.slice(0, 200) })
    return { state: 'failed' }
  }
  try {
    const reader = await openReader({
      pds, did, space: chatSpace(did), key: config.attestationKey, clientId: clientMetadataUrl(config.accountsOrigin), kem: kemKey(doc), guard,
    }).catch(error => {
      if (error.code !== 'NotAllowedReader') throw error
      return null
    })
    if (!reader) {
      // Either the member has no chat Space, or this backup is not named in its policy: the home answers both the same.
      if (had) return fail('This backup can no longer read the chat Space; the last complete copy is kept')
      removeChats(dir)
      store.update(did, { chat_state: 'none', chat_rev: null, chat_records: 0, chat_digest: null, chat_checked_at: now, chat_error: null })
      return { state: 'none' }
    }
    const readRev = async () => { try { return (await reader.commit()).commit?.rev ?? null } catch (error) { if (error.status === 403) throw error; return null } }
    let rev = await readRev()
    if (!force && had && rev && rev === e.chat_rev && readChats(dir)) {
      store.update(did, { chat_checked_at: now, chat_error: null })
      return { state: 'ok', changed: false }
    }
    let records, after
    for (let attempt = 1; ; attempt += 1) {
      records = (await reader.records(MAX_CHAT_RECORDS, { maxPages: MAX_CHAT_PAGES })).map(({ collection, rkey, value }) => ({ collection, rkey, value }))
      after = await readRev()
      // A host that gives no revision cannot prove the read was whole; the profile copy takes the same risk, the chat copy does not.
      if (!rev || !after) throw new Error('The home gave no revision for the chat Space, so a complete copy cannot be confirmed')
      if (after === rev) break
      if (attempt === 3) throw new Error('The chat Space kept changing while it was copied; will try again')
      rev = after
    }
    if (Buffer.byteLength(JSON.stringify(records)) > MAX_CHAT_BYTES) throw new Error('The chat Space exceeds the standby size limit')
    let spaceStar = null
    try {
      const archive = await reader.archive(MAX_RECORD_BYTES * 4)
      if ((await readRev()) === rev) spaceStar = archive.bytes
    } catch { /* optional, like the profile's archive */ }
    const digest = contentDigest(records)
    const manifest = { did, space: chatSpace(did), rev, syncedAt: now, digest, count: records.length }
    const current = store.get(did)
    if (!current || current.status !== 'active') return { skipped: true }
    writeChats(dir, { records, spaceStar, manifest })
    store.update(did, { chat_state: 'ok', chat_rev: rev, chat_records: records.length, chat_digest: digest, chat_synced_at: now, chat_checked_at: now, chat_error: null })
    return { state: 'ok', changed: true, records: records.length }
  } catch (error) {
    return fail(`Chat copy failed: ${String(error.message).slice(0, 150)}`)
  }
}

async function syncProfileLocked(ctx, did, { force, allowPending, activate }, found = {}) {
  const { config, store } = ctx
  const e = store.get(did)
  if (!e || !(e.status === 'active' || (allowPending && e.status === 'pending'))) return { skipped: 'not syncing this enrollment' }
  const now = Date.now()
  const guard = !config.allowLocal
  try {
    const doc = await asPlcLookup(plcDocument(config.plcUrl, did))
    const endpoint = pdsEndpoint(doc)
    if (new URL(endpoint).origin === new URL(config.publicPds).origin) return { skipped: 'identity already points at this home' }
    const pds = await assertPublicHttps(endpoint, config.allowLocal)
    Object.assign(found, { doc, pds })
    const reader = await openReader({
      pds, did, space: ownerSpace(did), key: config.attestationKey, clientId: clientMetadataUrl(config.accountsOrigin), kem: kemKey(doc), guard,
    })
    let rev = null
    try { rev = (await reader.commit()).commit?.rev ?? null } catch (error) { if (error.status === 403) throw error }
    if (!force && rev && rev === e.last_rev) {
      const publicRepo = await publicRepoState(pds, did, e, { guard })
      if (publicRepo !== 'moved') {
        store.update(did, { last_checked_at: now, ...confirmedPatch(publicRepo, now), fail_count: 0, last_error: null, primary_down_since: null })
        return { changed: false, rev, publicRepo }
      }
    }
    const dir = store.dir(did)
    const records = (await reader.records(MAX_RECORDS)).map(({ collection, rkey, value }) => ({ collection, rkey, value }))
    if (Buffer.byteLength(JSON.stringify(records)) > MAX_RECORD_BYTES) throw new Error('The records in the Space exceed the standby size limit')
    const wanted = await reader.blobCids(MAX_BLOBS)
    const held = new Map()
    try { for (const item of readCopy(dir).manifest.blobs) held.set(item.cid, item) } catch {}
    const blobs = new Map()
    const manifestBlobs = []
    let total = 0
    for (const cid of wanted) {
      if (held.has(cid) && fs.existsSync(path.join(dir, 'blobs', cid))) {
        total += held.get(cid).size
        if (total > MAX_TOTAL_BYTES) throw new Error('The media in the Space exceed the standby size limit')
        blobs.set(cid, null)
        manifestBlobs.push(held.get(cid))
        continue
      }
      const { bytes, headers } = await reader.blob(cid, Math.min(MAX_BLOB_BYTES, MAX_TOTAL_BYTES - total))
      if (!blobMatchesCid(cid, bytes)) throw new Error(`Blob ${cid} failed verification`)
      total += bytes.length
      blobs.set(cid, bytes)
      manifestBlobs.push({ cid, mime: headers.get('content-type') ?? 'application/octet-stream', size: bytes.length })
    }
    // The public repository holds little for a dating member, but a takeover restores it too.
    let repoCar = null
    let repoRev = e.last_repo_rev
    // Does the copy now match the home's public repository? Only then is it "confirmed current".
    let publicRepo = 'unknown'
    try {
      const latest = await jfetch(`${pds}/xrpc/com.atproto.sync.getLatestCommit?${new URLSearchParams({ did })}`, { guard })
      if (latest.rev !== e.last_repo_rev) {
        const { bytes } = await jfetch(`${pds}/xrpc/com.atproto.sync.getRepo?${new URLSearchParams({ did })}`, { raw: true, timeout: 60000, maxBytes: MAX_REPO_BYTES, guard })
        repoCar = bytes
        repoRev = latest.rev
      }
      publicRepo = 'current'
    } catch (error) {
      // the public repository is optional: an account without one is current, a repository that could not be read is not confirmed
      if (error.answered && error.status >= 400 && error.status < 500 && !e.last_repo_rev) publicRepo = 'none'
    }
    // The Space's archive lets a takeover import the Space in one step; the records above stay the fallback.
    // It is kept only when the Space's revision is known and unchanged since the first read of this sync, so it can
    // never describe a different revision than the records beside it.
    let spaceStar = null
    try {
      const archive = await reader.archive(MAX_RECORD_BYTES * 4)
      if (rev && (await reader.commit()).commit?.rev === rev) spaceStar = archive.bytes
    } catch { /* optional */ }
    const digest = contentDigest(records)
    const manifest = {
      did, space: ownerSpace(did), rev, repoRev, syncedAt: now, digest,
      records: records.map(r => ({ collection: r.collection, rkey: r.rkey })), blobs: manifestBlobs,
    }
    // The row may have changed while the network calls ran (a takeover started in another
    // process). Check again immediately before replacing the copy.
    const current = store.get(did)
    if (!current || !(current.status === 'active' || (allowPending && current.status === 'pending'))) return { skipped: 'enrollment changed during the sync' }
    writeCopy(dir, { records, blobs, repoCar, spaceStar, manifest })
    store.update(did, {
      last_rev: rev, last_repo_rev: repoRev, last_synced_at: now, last_checked_at: now, ...confirmedPatch(publicRepo, now), record_count: records.length,
      blob_count: manifestBlobs.length, byte_count: total, digest, fail_count: 0, last_error: null, primary_down_since: null,
      handle: (doc.alsoKnownAs?.find(a => a.startsWith('at://')) ?? '').slice(5) || e.handle, primary_pds: pds,
      // The first copy of an enrollment turns it active in the same locked step, so an expiry
      // task can never delete it between the copy and the status change.
      ...(activate ? { status: 'active', activated_at: Date.now() } : {}),
    })
    return { changed: true, rev, records: records.length, blobs: manifestBlobs.length, digest }
  } catch (error) {
    if (store.get(did)) {
      store.update(did, {
        last_checked_at: now, fail_count: e.fail_count + 1, last_error: String(error.message).slice(0, 300),
        primary_down_since: nextPrimaryDownSince(error, e, now),
      })
    }
    throw error
  }
}

export function startPolling(ctx, log = console) {
  let running = false
  const pass = async () => {
    for (const e of ctx.store.all('active')) {
      try { await syncEnrollment(ctx, e) } catch (error) { log.error(`sync ${e.did.slice(-6)}: ${error.message}`) }
    }
  }
  const run = async () => {
    if (running) return
    running = true
    try { await pass() } finally { running = false }
  }
  return setInterval(run, ctx.config.pollSeconds * 1000).unref()
}
