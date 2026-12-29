import fs from 'node:fs'
import path from 'node:path'
import { asPlcLookup, assertPublicHttps, blobMatchesCid, classifyConnectionError, contentDigest, HttpError, jfetch, logText, nextPrimaryDownSince, recordedDownSince } from './common.mjs'
import { kemKey, pdsEndpoint, plcDocument } from './plc.mjs'
import { chatSpace, clientMetadataUrl, MAX_CHAT_BYTES, MAX_CHAT_PAGES, MAX_CHAT_RECORDS, openReader, ownerSpace } from './space-read.mjs'
import { blobIntact, blobPresent, copyDamage, currentCopyPath, hasChatCopy, readCopyManifest, removeChats, writeChats, writeCopy } from './store.mjs'

const MAX_BLOB_BYTES = 64 * 1024 * 1024
const MAX_REPO_BYTES = 64 * 1024 * 1024
const MAX_RECORDS = 2000
const MAX_BLOBS = 100
const MAX_TOTAL_BYTES = 256 * 1024 * 1024
const MAX_RECORD_BYTES = 16 * 1024 * 1024
const MAX_ACTIVE_SYNCS = 2
const MAX_WAITING_SYNCS = 16
// How many homes the poller works on at the same time. Each has at most one sync in the pool above, so app requests
// always find room there.
const MAX_HOMES = 8
// One member gets this long for the profile and the chats together, however slowly their home answers.
const SYNC_TIME_MS = 10 * 60 * 1000
const syncPools = new WeakMap()

// A home that answers 429 is not down, it asks for fewer requests. All members of that home then wait for the time it
// names (kept between 30 seconds and 15 minutes; 5 minutes when it names none), or every poll would keep the limit up.
const PAUSE_MS = { min: 30 * 1000, unknown: 5 * 60 * 1000, max: 15 * 60 * 1000 }
const pausedHomes = new Map()
const originOf = url => { try { return new URL(url).origin } catch { return null } }
const noteRateLimit = (pds, error) => {
  if (error.status !== 429 || !error.answered) return
  pausedHomes.set(originOf(pds), Date.now() + Math.min(PAUSE_MS.max, Math.max(PAUSE_MS.min, error.retryAfterMs ?? PAUSE_MS.unknown)))
}
// How much longer (in milliseconds) this home is left alone; 0 when it is not.
export function homePause(pds) {
  const home = originOf(pds)
  const left = (pausedHomes.get(home) ?? 0) - Date.now()
  if (left > 0) return left
  pausedHomes.delete(home)
  return 0
}

// Does the home answer nothing at all, not even the plain question whether it is there?
const answersNothing = (home, guard) => jfetch(`${home}/xrpc/_health`, { timeout: 8000, guard, maxBytes: 64 * 1024 })
  .then(() => false, error => classifyConnectionError(error).state === 'down')

const commitRev = value => typeof value === 'string' && value.trim() ? value : null
const getPublicRepoRevision = async (pds, did, options) => {
  const latest = await jfetch(`${pds}/xrpc/com.atproto.sync.getLatestCommit?${new URLSearchParams({ did })}`, { ...options, maxBytes: 64 * 1024 })
  return commitRev(latest?.rev)
}
const noPublicRepo = (error, enrollment) => error.answered && error.code === 'RepoNotFound'
  && (error.status === 400 || error.status === 404) && !enrollment.last_repo_rev

// The copy also holds the member's public repository (repo.car), so an unchanged Space revision alone does not
// make it current. A cheap request for the public repository's latest revision settles it:
//   current  the revision is the one the copy holds
//   moved    it differs: a full sync fetches the new repository
//   none     the home returned RepoNotFound and the copy never held a repository
//   unknown  it could not be read (a failed connection, a 5xx, or no repository although the copy has one):
//            the copy is not confirmed current on that basis
export async function publicRepoState(pds, did, e, options = {}) {
  let latest
  try {
    latest = await getPublicRepoRevision(pds, did, options)
  } catch (error) {
    noteRateLimit(pds, error)
    return noPublicRepo(error, e) ? 'none' : 'unknown'
  }
  if (!latest) return 'unknown'
  return latest === e.last_repo_rev ? 'current' : 'moved'
}
// Only a state that says the copy matches the home moves the "confirmed current" time (last_ok_at) forward.
export const confirmedPatch = (state, now) => (state === 'current' || state === 'none' ? { last_ok_at: now } : {})

// A copy on a disk can go bad without anybody touching it, and only the member's home can replace what is lost. To read
// every byte of every copy at each check would be too much: a check looks at the sizes, and the first one after a start
// and then one a day reads the whole copy back. What is damaged is fetched again, as if the Space had moved.
const FULL_CHECK_MS = 24 * 3600 * 1000
const fullChecks = new Map()
function findDamage(dir, now) {
  if (now - (fullChecks.get(dir) ?? -Infinity) < FULL_CHECK_MS) return null
  const damage = copyDamage(dir)
  if (!damage.records && !damage.chats && !damage.media.length) fullChecks.set(dir, now)
  return damage
}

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
// is for the first copy during enrollment; every other caller needs an active enrollment. `silent` comes from the poller
// alone: the homes that answered nothing in this round, each with the moment and the error. That is then the answer for
// every other member who lives there, so an outage is recorded for all of them at once. To ask for each of them would
// make the round so long that copies look old because of it.
export function syncEnrollment(ctx, enrollment, { force = false, allowPending = false, activate = false, silent } = {}) {
  const pause = homePause(enrollment.primary_pds)
  if (pause) return Promise.reject(new HttpError(503, `The member's home asked for fewer requests; try again in ${Math.ceil(pause / 60000)} min`, 'SyncBusy'))
  if (!syncPools.has(ctx)) syncPools.set(ctx, { running: 0, waiting: [], jobs: new Map() })
  const pool = syncPools.get(ctx)
  const key = `${enrollment.did}/${force}/${allowPending}/${activate}`
  if (pool.jobs.has(key)) return pool.jobs.get(key)
  if (pool.jobs.size >= MAX_ACTIVE_SYNCS + MAX_WAITING_SYNCS) return Promise.reject(new HttpError(503, 'The standby is busy making copies; try again shortly', 'SyncBusy'))
  const startNext = () => {
    const next = pool.waiting.shift()
    if (!next) return
    pool.running += 1
    void next().finally(() => { pool.running -= 1; startNext() })
  }
  const job = withLock(enrollment.did, () => new Promise((resolve, reject) => {
    pool.waiting.push(async () => {
      try { resolve(await syncLocked(ctx, enrollment.did, { force, allowPending, activate, silent })) }
      catch (error) { reject(error) }
    })
    if (pool.running < MAX_ACTIVE_SYNCS) startNext()
  }))
  pool.jobs.set(key, job)
  const forget = () => pool.jobs.delete(key)
  void job.then(forget, forget)
  return job
}

// The profile copy first, exactly as before; the chat copy after it. A failing chat copy never fails or delays the
// profile copy: it is recorded in the chat_* columns and shown in the status.
async function syncLocked(ctx, did, options) {
  const found = { deadline: Date.now() + SYNC_TIME_MS }
  let result
  try { result = await syncProfileLocked(ctx, did, options, found) } catch (error) {
    // A profile-only fault must not leave the chat status looking current: the chat copy is still tried. Not at a home
    // that did not answer: that would only run into the same timeout once more.
    if (found.doc && !options.activate && !homePause(found.pds) && classifyConnectionError(error).state !== 'down') await syncChatsLocked(ctx, did, { ...found, force: options.force }).catch(() => {})
    throw error
  }
  if (result?.skipped || !found.doc || homePause(found.pds)) return result
  const chats = await syncChatsLocked(ctx, did, { ...found, force: options.force })
  return { ...result, chats }
}

// Copy the member's chat Space when this backup is allowed to read it. The copy is replaced only by a complete read
// of one revision: the Space's revision is read before and after the records, and a Space that changed meanwhile is
// read again (three tries) rather than copied half-way. Records are copied exactly as the home holds them. Nothing
// from a record is ever written to a log, an error or a status; messages here name counts and limits only.
export async function syncChatsLocked(ctx, did, { doc, pds, force, damage, deadline }) {
  const { config, store } = ctx
  const e = store.get(did)
  if (!e || e.status !== 'active') return { skipped: true }
  const now = Date.now()
  const dir = store.dir(did)
  const guard = !config.allowLocal
  const had = hasChatCopy(dir)
  const fail = message => {
    store.update(did, { chat_state: 'failed', chat_checked_at: now, chat_error: message.slice(0, 200) })
    return { state: 'failed' }
  }
  try {
    const reader = await openReader({
      pds, did, space: chatSpace(did), key: config.attestationKey, clientId: clientMetadataUrl(config.accountsOrigin), kem: kemKey(doc), guard, redactError: true, deadline,
    }).catch(error => {
      if (error.code !== 'NotAllowedReader') throw error
      return null
    })
    if (!reader) {
      // Either the member has no chat Space, or this backup is not named in its policy: the home answers both the same.
      if (had) return fail('This backup can no longer read the chat Space; the last complete copy is kept')
      removeChats(dir)
      store.update(did, { chat_state: 'none', chat_rev: null, chat_records: 0, chat_digest: null, chat_synced_at: null, chat_checked_at: now, chat_error: null })
      return { state: 'none' }
    }
    // `unwritten`: the home knows the Space and says that nothing was ever written to it, so it has no revision yet.
    let unwritten = false
    const readRev = async () => {
      try { return commitRev((await reader.commit()).commit?.rev) } catch (error) {
        if (error.status === 403) throw error
        unwritten = error.answered === true && error.status === 400 && error.code === 'RepoNotFound'
        return null
      }
    }
    let rev = await readRev()
    if (!force && had && !damage?.chats && rev && rev === e.chat_rev) {
      store.update(did, { chat_state: 'ok', chat_checked_at: now, chat_error: null })
      return { state: 'ok', changed: false }
    }
    let records, after
    for (let attempt = 1; ; attempt += 1) {
      records = await reader.records(MAX_CHAT_RECORDS, { maxBytes: MAX_CHAT_BYTES, maxPages: MAX_CHAT_PAGES })
      after = await readRev()
      if (unwritten && !rev && !after && !records.length && !had) {
        store.update(did, { chat_state: 'ok', chat_rev: null, chat_records: 0, chat_digest: contentDigest([]), chat_synced_at: now, chat_checked_at: now, chat_error: null })
        return { state: 'ok', changed: false, records: 0 }
      }
      // A host that gives no revision cannot prove the read was whole.
      if (!rev || !after) throw new Error('The home gave no revision for the chat Space, so a complete copy cannot be confirmed')
      if (after === rev) break
      if (attempt === 3) throw new Error('The chat Space kept changing while it was copied; will try again')
      rev = after
    }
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
    noteRateLimit(pds, error)
    return fail(`Chat copy failed: ${String(error.message).slice(0, 150)}`)
  }
}

async function syncProfileLocked(ctx, did, { force, allowPending, activate, silent }, found) {
  const { config, store } = ctx
  const e = store.get(did)
  if (!e || !(e.status === 'active' || (allowPending && e.status === 'pending'))) return { skipped: 'not syncing this enrollment' }
  const now = Date.now()
  const guard = !config.allowLocal
  const { deadline } = found
  let downSince = recordedDownSince(e, now, config.pollSeconds)
  let answered = false
  let home, known
  try {
    const doc = await asPlcLookup(plcDocument(config.plcUrl, did))
    const endpoint = pdsEndpoint(doc)
    home = new URL(endpoint).origin
    if (home === new URL(config.publicPds).origin) return { skipped: 'identity already points at this home' }
    // The member moved since the last check. An outage belongs to the home where it was seen, so it does not come along.
    if (originOf(e.primary_pds) !== home) {
      if (e.primary_pds) downSince = null
      store.update(did, { primary_pds: home, primary_down_since: downSince })
    }
    known = silent?.get(home)
    if (known) throw known.error
    const pds = await assertPublicHttps(endpoint, config.allowLocal)
    Object.assign(found, { doc, pds })
    const reader = await openReader({
      pds, did, space: ownerSpace(did), key: config.attestationKey, clientId: clientMetadataUrl(config.accountsOrigin), kem: kemKey(doc), guard, deadline,
    })
    // The home has just answered, so an outage recorded before is over, however this sync ends. Without this a copy
    // that fails again and again for another reason would keep the mark of an outage long past, and look current.
    answered = true
    downSince = null
    if (e.primary_down_since != null) store.update(did, { primary_down_since: null, primary_down_seen_at: null })
    const rev = commitRev((await reader.commit()).commit?.rev)
    if (!rev) throw new Error('The home gave no revision for the profile Space')
    const dir = store.dir(did)
    const previous = currentCopyPath(dir)
    let previousManifest
    try { previousManifest = readCopyManifest(dir) } catch { /* No complete previous copy. */ }
    const previousBlobs = Array.isArray(previousManifest?.blobs) ? previousManifest.blobs : null
    const heldRepo = fs.existsSync(path.join(previous, 'repo.car')) ? e.last_repo_rev : null
    const copyPresent = previousManifest?.rev === rev && fs.existsSync(path.join(previous, 'records.json'))
      && previousBlobs?.every(item => blobPresent(previous, item))
    if (copyPresent) found.damage = findDamage(dir, now)
    const copyWhole = copyPresent && !found.damage?.records && !found.damage?.media.length
    if (!force && rev === e.last_rev && copyWhole && (heldRepo || !e.last_repo_rev)) {
      const publicRepo = await publicRepoState(pds, did, e, { guard, deadline })
      if (publicRepo !== 'moved') {
        store.update(did, { last_checked_at: now, ...confirmedPatch(publicRepo, now), fail_count: 0, last_error: null, primary_down_since: null })
        return { changed: false, rev, publicRepo }
      }
    }
    const records = await reader.records(MAX_RECORDS, { maxBytes: MAX_RECORD_BYTES })
    const wanted = await reader.blobCids(MAX_BLOBS)
    const held = new Map((previousBlobs ?? []).map(item => [item.cid, item]))
    const blobs = new Map()
    const manifestBlobs = []
    let total = 0
    for (const cid of wanted) {
      if (held.has(cid) && blobIntact(previous, held.get(cid))) {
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
    let repoRev = heldRepo
    // Does the copy now match the home's public repository? Only then is it "confirmed current".
    let publicRepo = 'unknown'
    let latest = null
    try {
      latest = await getPublicRepoRevision(pds, did, { guard, deadline })
    } catch (error) {
      noteRateLimit(pds, error)
      if (noPublicRepo(error, e)) publicRepo = 'none'
    }
    if (latest && latest !== repoRev) {
      try {
        const { bytes } = await jfetch(`${pds}/xrpc/com.atproto.sync.getRepo?${new URLSearchParams({ did })}`, { raw: true, timeout: 60000, maxBytes: MAX_REPO_BYTES, guard, deadline })
        if (await getPublicRepoRevision(pds, did, { guard, deadline }) === latest) {
          repoCar = bytes
          repoRev = latest
        }
      } catch { /* The public repository could not be copied. */ }
    }
    if (latest && latest === repoRev) publicRepo = 'current'
    // The Space's archive lets a takeover import the Space in one step; the records above stay the fallback.
    // It is kept only when the Space's revision is known and unchanged since the first read of this sync, so it can
    // never describe a different revision than the records beside it.
    let spaceStar = null
    try {
      const archive = await reader.archive(MAX_RECORD_BYTES * 4)
      spaceStar = archive.bytes
    } catch { /* optional */ }
    if (commitRev((await reader.commit()).commit?.rev) !== rev) throw new Error('The profile Space changed during the copy; will try again')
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
    fullChecks.delete(dir)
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
    if (found.pds) noteRateLimit(found.pds, error)
    const down = classifyConnectionError(error).state === 'down'
    // An outage that begins after the home had answered begins now, not when this sync started.
    const failedAt = known?.at ?? (answered ? Date.now() : now)
    if (store.get(did)) {
      store.update(did, {
        last_checked_at: now, fail_count: e.fail_count + 1, last_error: logText(error.message),
        primary_down_since: nextPrimaryDownSince(error, { primary_down_since: downSince }, failedAt),
        ...(down ? { primary_down_seen_at: failedAt } : {}),
      })
    }
    // Is it the home, or only something about this member? Only a home that answers nothing at all is down for everybody.
    if (silent && down && !known && await answersNothing(home, guard)) silent.set(home, { at: failedAt, error })
    throw error
  }
}

// Each home has a worker of its own that checks its members one after the other, so a slow home makes only its own
// members wait. A home whose last round is not finished sits out the next one.
export function startPolling(ctx, log = console) {
  const busy = new Set()
  let waiting = []
  const checkHome = async members => {
    const silent = new Map()
    let logged
    for (const e of members) {
      if (homePause(e.primary_pds)) return
      try { await syncEnrollment(ctx, e, { silent }) } catch (error) {
        // A silent home gives the same error for each of its members: one line is enough.
        if (error !== logged) log.error(`sync ${e.did.slice(-6)}: ${logText(error.message)}`)
        logged = error
      }
    }
  }
  const startNext = () => {
    while (waiting.length && busy.size < MAX_HOMES) {
      const [home, members] = waiting.shift()
      busy.add(home)
      void checkHome(members).finally(() => { busy.delete(home); startNext() })
    }
  }
  const run = () => {
    // Longest unchecked first, so members left out while their home was paused are the first ones afterwards.
    const enrollments = ctx.store.all('active').sort((a, b) => (a.last_checked_at ?? 0) - (b.last_checked_at ?? 0))
    waiting = [...Map.groupBy(enrollments, e => originOf(e.primary_pds))].filter(([home]) => !busy.has(home))
    startNext()
  }
  return setInterval(run, ctx.config.pollSeconds * 1000).unref()
}
