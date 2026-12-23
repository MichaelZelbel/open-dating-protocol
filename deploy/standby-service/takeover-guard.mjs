import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { HttpError } from './common.mjs'

// Everything that decides whether a takeover may start, and the lock that keeps two takeovers
// for one member apart. No network, no PLC, so it is tested on its own (takeover-guard.test.mjs).

const DOWN_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'EPIPE'])
const isTlsCode = code => /^(CERT_|ERR_TLS_|ERR_SSL_|DEPTH_ZERO_|UNABLE_TO_|SELF_SIGNED_)/.test(code)

// What one health request to the primary home tells us.
//   ok        the home answered with a success status
//   answered  the home answered with an error status (a 500 is a home that is alive but broken), or its
//             TLS handshake failed: something is running there, so this is never "dead"
//   down      only a refused or reset connection, an unreachable address, an unresolvable name or a timeout
// Anything else (a refusal of the address itself, a bug) is thrown: not knowing is never "the home is dead".
export function classifyProbeError(error) {
  if (error?.answered) return { state: 'answered', status: error.status }
  const code = typeof error?.code === 'string' ? error.code : (typeof error?.cause?.code === 'string' ? error.cause.code : '')
  if (isTlsCode(code)) return { state: 'answered', tls: code }
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || DOWN_CODES.has(code)) return { state: 'down', reason: error.name === 'TimeoutError' ? 'timeout' : (code || 'aborted') }
  // plain fetch (local test setups) reports a refused connection as a TypeError without a usable code
  if (error?.name === 'TypeError' && !error.status) return { state: 'down', reason: 'connection failed' }
  throw error
}

// Probe `count` times, `gapMs` apart. One answer of any kind stops the probing: the home is alive.
// The home counts as down only when every probe failed to connect.
export async function probeSeveralTimes(attempt, { count = 3, gapMs = 4000, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const results = []
  for (let i = 0; i < count; i += 1) {
    if (i > 0) await sleep(gapMs)
    let result
    try { await attempt(); result = { state: 'ok' } } catch (error) { result = classifyProbeError(error) }
    results.push(result)
    if (result.state !== 'down') return { state: result.state, status: result.status, tls: result.tls, attempts: results.length, results }
  }
  return { state: 'down', attempts: results.length, results }
}

// How current is the copy? `last_synced_at` is when its content last CHANGED: a member who changed nothing
// for weeks still has a current copy. `last_ok_at` is the last poll that compared the copy with the home
// and found it current. The copy is as current as the home was when that poll ran, so it is old when
// that moment lies well before the home went down.
export function assessCopy(e, { now, maxGapMs }) {
  const verifiedAt = e.last_ok_at ?? null
  const reference = e.primary_down_since ?? now
  const gapMs = verifiedAt == null ? null : Math.max(0, reference - verifiedAt)
  return {
    lastChangedAt: e.last_synced_at ?? null,
    lastVerifiedAt: verifiedAt,
    verifiedAgoMs: verifiedAt == null ? null : Math.max(0, now - verifiedAt),
    gapBeforeOutageMs: gapMs,
    old: verifiedAt == null || gapMs > maxGapMs,
  }
}

const minutes = ms => Math.round(ms / 60000)
const at = ms => new Date(ms).toISOString()
export const describeCopy = copy => copy.lastVerifiedAt == null
  ? `Copy: content last changed ${copy.lastChangedAt ? at(copy.lastChangedAt) : 'never'}; it has not been confirmed up to date since this check was added`
  : `Copy: content last changed ${copy.lastChangedAt ? at(copy.lastChangedAt) : 'never'}; last confirmed up to date ${at(copy.lastVerifiedAt)}${copy.gapBeforeOutageMs == null ? '' : ` (${minutes(copy.gapBeforeOutageMs)} min before the primary went down)`}`

// Throws the reason a takeover may not start, or returns what the operator should know.
//   --force            lets the takeover go ahead although the primary answers or was not recorded down long enough
//   --accept-old-copy  is the only thing that lets it go ahead with a copy that was not current when the home went down
export function checkTakeoverAllowed({ probe, e, now, minDownMs, maxGapMs, force = false, acceptOldCopy = false }) {
  const copy = assessCopy(e, { now, maxGapMs })
  const downFor = e.primary_down_since == null ? null : now - e.primary_down_since
  if (!force) {
    if (probe.state !== 'down') {
      const what = probe.state === 'ok' ? 'answers its health check'
        : probe.tls ? `has something running that fails its TLS handshake (${probe.tls})`
          : `answers with an error (HTTP ${probe.status}), so it is alive but maybe broken`
      throw new HttpError(409, `The primary home ${what}; refusing to take over. Use --force only if you are sure it is broken and will stay broken.`, 'PrimaryAlive')
    }
    if (downFor == null) {
      throw new HttpError(409, `This standby's own polling has not recorded the primary home as down, although ${probe.attempts} connection attempts just failed. Wait for the next poll, or use --force if you are sure.`, 'PrimaryNotRecordedDown')
    }
    if (downFor < minDownMs) {
      throw new HttpError(409, `This standby has recorded the primary home as down for only ${minutes(downFor)} min; the minimum is ${minutes(minDownMs)} min (ODP_STANDBY_MIN_PRIMARY_DOWN_MINUTES). Wait, or use --force if you are sure.`, 'PrimaryNotDownLongEnough')
    }
  }
  if (copy.old && !acceptOldCopy) {
    const detail = copy.lastVerifiedAt == null
      ? 'It has not been confirmed up to date since the check was added, so how old it is cannot be told.'
      : `It was last confirmed up to date ${at(copy.lastVerifiedAt)}, ${minutes(copy.gapBeforeOutageMs)} min before the primary went down (limit ${minutes(maxGapMs)} min, ODP_STANDBY_MAX_COPY_GAP_MINUTES), so changes the member made since may be lost.`
    throw new HttpError(409, `The copy is old. ${detail} Use --accept-old-copy to take over with it anyway (--force alone does not).`, 'CopyIsOld')
  }
  return { copy, downForMs: downFor }
}

// One takeover or abort at a time per member, across processes. The lock is a small SQLite file of its own,
// held by a transaction that stays open for the whole run. The operating system drops it when the process
// dies, however it dies, so nothing is left behind to clean up and a killed run can simply be resumed.
// busy_timeout is 0: a second run fails at once instead of waiting.
export function acquireMemberLock(dataDir, did) {
  const folder = path.join(dataDir, 'locks')
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  const file = path.join(folder, `${createHash('sha256').update(did).digest('hex').slice(0, 32)}.lock.sqlite`)
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=0')
    db.exec('BEGIN EXCLUSIVE')
  } catch (error) {
    try { db.close() } catch { /* nothing to close */ }
    if (/locked|busy/i.test(String(error.message)) || error.errcode === 5) {
      throw new HttpError(409, 'Another takeover or abort for this member is running right now; nothing was changed. Wait for it to finish.', 'TakeoverBusy')
    }
    throw error
  }
  let released = false
  return {
    release() {
      if (released) return
      released = true
      try { db.exec('ROLLBACK') } finally { db.close() }
    },
  }
}

export async function withMemberLock(dataDir, did, task) {
  const lock = acquireMemberLock(dataDir, did)
  try { return await task() } finally { lock.release() }
}
