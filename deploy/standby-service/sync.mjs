import fs from 'node:fs'
import path from 'node:path'
import { assertPublicHttps, blobMatchesCid, contentDigest, jfetch } from './common.mjs'
import { kemKey, pdsEndpoint, plcDocument } from './plc.mjs'
import { clientMetadataUrl, openReader, ownerSpace } from './space-read.mjs'
import { readCopy, writeCopy } from './store.mjs'

const MAX_BLOB_BYTES = 64 * 1024 * 1024
const MAX_REPO_BYTES = 64 * 1024 * 1024
const MAX_RECORDS = 2000
const MAX_BLOBS = 100
const MAX_TOTAL_BYTES = 512 * 1024 * 1024

const networkError = error => error.name === 'TimeoutError' || error.name === 'TypeError' || error.status >= 500

// Bring one member's copy up to date. A cheap check of the Space's commit revision comes
// first; records and blobs are fetched only when it moved (or when forced).
export async function syncEnrollment(ctx, e, { force = false } = {}) {
  const { config, store } = ctx
  const now = Date.now()
  try {
    const doc = await plcDocument(config.plcUrl, e.did)
    const endpoint = pdsEndpoint(doc)
    if (new URL(endpoint).origin === new URL(config.publicPds).origin) return { skipped: 'identity already points at this home' }
    const pds = await assertPublicHttps(endpoint, config.allowLocal)
    const reader = await openReader({
      pds, did: e.did, space: ownerSpace(e.did), key: config.attestationKey, clientId: clientMetadataUrl(config.accountsOrigin), kem: kemKey(doc),
    })
    let rev = null
    try { rev = (await reader.commit()).commit?.rev ?? null } catch (error) { if (error.status === 403) throw error }
    if (!force && rev && rev === e.last_rev) {
      store.update(e.did, { last_checked_at: now, fail_count: 0, last_error: null, primary_down_since: null })
      return { changed: false, rev }
    }
    const dir = store.dir(e.did)
    const records = (await reader.records()).map(({ collection, rkey, value }) => ({ collection, rkey, value }))
    if (records.length > MAX_RECORDS) throw new Error(`The Space holds more than ${MAX_RECORDS} records`)
    const wanted = await reader.blobCids()
    if (wanted.length > MAX_BLOBS) throw new Error(`The Space references more than ${MAX_BLOBS} blobs`)
    const held = new Map()
    try { for (const item of readCopy(dir).manifest.blobs) held.set(item.cid, item) } catch {}
    const blobs = new Map()
    const manifestBlobs = []
    for (const cid of wanted) {
      if (held.has(cid) && fs.existsSync(path.join(dir, 'blobs', cid))) {
        blobs.set(cid, null)
        manifestBlobs.push(held.get(cid))
        continue
      }
      const { bytes, headers } = await reader.blob(cid, MAX_BLOB_BYTES)
      if (!blobMatchesCid(cid, bytes)) throw new Error(`Blob ${cid} failed verification`)
      blobs.set(cid, bytes)
      manifestBlobs.push({ cid, mime: headers.get('content-type') ?? 'application/octet-stream', size: bytes.length })
    }
    // The public repository holds little for a dating member, but a takeover restores it too.
    let repoCar = null
    let repoRev = e.last_repo_rev
    try {
      const latest = await jfetch(`${pds}/xrpc/com.atproto.sync.getLatestCommit?${new URLSearchParams({ did: e.did })}`)
      if (latest.rev !== e.last_repo_rev) {
        const { bytes } = await jfetch(`${pds}/xrpc/com.atproto.sync.getRepo?${new URLSearchParams({ did: e.did })}`, { raw: true, timeout: 60000, maxBytes: MAX_REPO_BYTES })
        repoCar = bytes
        repoRev = latest.rev
      }
    } catch { /* the public repository is optional */ }
    const digest = contentDigest(records)
    const bytes = manifestBlobs.reduce((sum, b) => sum + b.size, 0)
    if (bytes > MAX_TOTAL_BYTES) throw new Error('The media in the Space exceed the standby size limit')
    const manifest = {
      did: e.did, space: ownerSpace(e.did), rev, repoRev, syncedAt: now, digest,
      records: records.map(r => ({ collection: r.collection, rkey: r.rkey })), blobs: manifestBlobs,
    }
    writeCopy(dir, { records, blobs, repoCar, manifest })
    store.update(e.did, {
      last_rev: rev, last_repo_rev: repoRev, last_synced_at: now, last_checked_at: now, record_count: records.length,
      blob_count: manifestBlobs.length, byte_count: bytes, digest, fail_count: 0, last_error: null, primary_down_since: null,
      handle: (doc.alsoKnownAs?.find(a => a.startsWith('at://')) ?? '').slice(5) || e.handle, primary_pds: pds,
    })
    return { changed: true, rev, records: records.length, blobs: manifestBlobs.length, digest }
  } catch (error) {
    store.update(e.did, {
      last_checked_at: now, fail_count: e.fail_count + 1, last_error: String(error.message).slice(0, 300),
      primary_down_since: networkError(error) ? (e.primary_down_since ?? now) : e.primary_down_since,
    })
    throw error
  }
}

export function startPolling(ctx, log = console) {
  let running = false
  const run = async () => {
    if (running) return
    running = true
    try { await pass() } finally { running = false }
  }
  const pass = async () => {
    for (const e of ctx.store.all('active')) {
      try { await syncEnrollment(ctx, ctx.store.get(e.did)) } catch (error) { log.error(`sync ${e.did.slice(-6)}: ${error.message}`) }
    }
  }
  return setInterval(run, ctx.config.pollSeconds * 1000).unref()
}
