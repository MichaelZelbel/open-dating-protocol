import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { HttpError, assertPublicHttps, b64u, contentDigest, jfetch, spacePolicy, stable, takeoverAllowedApps, unwrapSecret, wrapSecret } from './common.mjs'
import { keypairFromHex, newRotationKey, pdsEndpoint, plcData, plcDocument, updatePlc } from './plc.mjs'
import { seal } from './seal.mjs'
import { CHAT_SPACE, DATING_SPACE, MAX_CHAT_BYTES, MAX_CHAT_PAGES, MAX_CHAT_RECORDS, chatSpace, ownerSpace, readSpaceRecords } from './space-read.mjs'
import { currentCopyPath, readChats, readCopy, sealedNames } from './store.mjs'
import { assessCopy, checkTakeoverAllowed, describeCopy, probeSeveralTimes, withMemberLock } from './takeover-guard.mjs'

const xrpc = (base, method) => `${base}/xrpc/${method}`
const basic = password => `Basic ${Buffer.from(`admin:${password}`).toString('base64')}`

async function serviceJwt({ iss, aud, lxm, keypair }) {
  const now = Math.floor(Date.now() / 1000)
  const encode = value => b64u(JSON.stringify(value))
  const input = `${encode({ typ: 'JWT', alg: 'ES256K' })}.${encode({ iss, aud, lxm, iat: now, exp: now + 300, jti: randomUUID() })}`
  return `${input}.${b64u(await keypair.sign(Buffer.from(input)))}`
}

// Ask the primary home's health endpoint several times, spread over some seconds. Any answer at all (also a 500) means
// something is running there; only failed connections and timeouts count as down. A problem with the PLC directory or
// with the address in the identity is not an answer about the home, so it is thrown and stops the plan.
async function probePrimary(ctx, e, doc) {
  if (ctx.probePrimary) return ctx.probePrimary(e)
  const origin = await assertPublicHttps(pdsEndpoint(doc), ctx.config.allowLocal)
  return probeSeveralTimes(
    () => jfetch(`${origin}/xrpc/_health`, { timeout: 8000, guard: !ctx.config.allowLocal }),
    { count: 3, gapMs: ctx.config.probeGapSeconds * 1000 },
  )
}

// What would a takeover do, and is it allowed right now? Changes nothing.
export async function takeoverPlan(ctx, did, { force = false, acceptOldCopy = false } = {}) {
  const { config, store } = ctx
  const e = store.get(did)
  if (!e || !['active', 'takeover-running'].includes(e.status)) throw new HttpError(409, 'No active standby enrollment for this identity', 'NotEnrolled')
  if (!e.last_synced_at) throw new HttpError(409, 'The copy has never been synced', 'NoCopy')
  const doc = await plcDocument(config.plcUrl, did)
  const data = await plcData(config.plcUrl, did)
  // A takeover that stopped part-way resumes: the identity may already point here and the
  // primary no longer matters.
  const resuming = e.status === 'takeover-running'
  if (!resuming && new URL(pdsEndpoint(doc)).origin === new URL(config.publicPds).origin) throw new HttpError(409, 'The identity already lives on this home', 'AlreadyHere')
  if (!data.rotationKeys.includes(e.rotation_did)) throw new HttpError(409, 'This standby no longer holds a rotation key for the identity', 'KeyMissing')
  // The takeover appends this home's own PDS key; refuse now rather than half-way through.
  if (!resuming && data.rotationKeys.length >= MAX_ROTATION_KEYS) throw new HttpError(409, `The PLC entry already holds ${MAX_ROTATION_KEYS} rotation keys; remove an unused one with the member recovery key first`, 'TooManyKeys')
  // A resumed takeover has already passed these checks and snapshotted its copy; only a fresh start is checked.
  const now = ctx.now?.() ?? Date.now()
  const limits = { now, minDownMs: config.minPrimaryDownMinutes * 60000, maxGapMs: config.maxCopyGapMinutes * 60000 }
  let probe = null
  let verdict
  if (resuming) verdict = { copy: assessCopy(e, limits), downForMs: e.primary_down_since == null ? null : now - e.primary_down_since }
  else {
    probe = await probePrimary(ctx, e, doc)
    verdict = checkTakeoverAllowed({ probe, e, force, acceptOldCopy, ...limits })
  }
  const reachable = probe ? probe.state !== 'down' : false
  const registry = (await jfetch(`${config.accountsOrigin}/v1/apps`)).apps
  const known = new Map(registry.map(app => [app.id, app.clientId]))
  const shared = JSON.parse(e.shared_apps)
  const skippedApps = shared.filter(id => !known.has(id))
  if (!known.has(e.app_id)) throw new HttpError(409, 'The enrolling app is not registered at this home', 'AppNotRegistered')
  // The enrolling app always keeps access, so the list is never empty (see spacePolicy).
  const allowedApps = takeoverAllowedApps(known, e.app_id, shared)
  return { e, doc, data, reachable, probe, copy: verdict.copy, downForMs: verdict.downForMs, allowedApps, skippedApps, handleLabel: (e.handle ?? 'member').split('.')[0] }
}

// One run at a time per member: a second takeover or abort for the same member fails at once and changes nothing.
// The lock dies with the process, so a run that was killed can be resumed by starting `run` again.
export function takeover(ctx, did, options = {}) {
  return withMemberLock(ctx.config.dataDir, did, () => takeoverLocked(ctx, did, options))
}

async function takeoverLocked(ctx, did, { force = false, acceptOldCopy = false, skipChats = false, log = () => {} } = {}) {
  const { config, store } = ctx
  const plan = await takeoverPlan(ctx, did, { force, acceptOldCopy })
  log(describeCopy(plan.copy))
  const { e } = plan
  const signer = await keypairFromHex(unwrapSecret(config.keySecret, e.rotation_key))
  const state = e.takeover_state ? JSON.parse(e.takeover_state) : { step: 'start' }
  const save = patch => { Object.assign(state, patch); store.update(did, { status: 'takeover-running', takeover_state: JSON.stringify(state) }) }
  // Stop the poller from touching this member's copy, then work from a private snapshot so
  // a sync that was already running cannot swap files under the restore.
  save({})
  // The alpha PDS refuses createSpace and record writes on a deactivated account, so the
  // private Space is restored after activation; the public repository goes in before.
  const order = ['start', 'temp-key', 'account', 'public', 'identity', 'activated', 'restored', 'chats']
  const done = step => order.indexOf(state.step) >= order.indexOf(step)
  const live = store.dir(did)
  const dir = `${live}.takeover`
  if (!fs.existsSync(dir)) {
    // Copy aside and rename, so an interrupted copy is never mistaken for a snapshot.
    // A sync that was already running can still swap the live directory for a moment, so retry.
    for (let attempt = 1; ; attempt += 1) {
      try {
        fs.rmSync(`${dir}.partial`, { recursive: true, force: true })
        fs.cpSync(currentCopyPath(live), `${dir}.partial`, { recursive: true })
        // A sync swapping the directory mid-copy can mix two generations without an error.
        const copied = readCopy(`${dir}.partial`)
        if (contentDigest(copied.records) !== copied.manifest.digest || copied.manifest.blobs.some(b => !fs.existsSync(path.join(`${dir}.partial`, 'blobs', b.cid)))) throw new Error('The copy changed while it was snapshotted')
        const copiedChats = readChats(`${dir}.partial`)
        if (copiedChats && contentDigest(copiedChats.records) !== copiedChats.manifest.digest) throw new Error('The chat copy changed while it was snapshotted')
        break
      } catch (error) {
        if (attempt === 4) throw error
        await new Promise(resolve => setTimeout(resolve, 500))
      }
    }
    fs.renameSync(`${dir}.partial`, dir)
  }
  const { records, manifest } = readCopy(dir)

  if (!done('temp-key')) {
    // The old home cannot sign for the identity, so first point the identity's signing key
    // at a throwaway key the standby holds. The rotation key authorises this change.
    // The throwaway key and the original signing key are saved before the operation is sent,
    // so a run that dies after sending it can still finish or be aborted correctly.
    if (!state.tempKey) {
      const temp = await newRotationKey()
      const current = await plcData(config.plcUrl, did)
      save({
        tempKey: wrapSecret(config.keySecret, temp.hex), tempDid: temp.did, originalSigningKey: current.verificationMethods.atproto,
        password: wrapSecret(config.keySecret, b64u(randomBytes(24))),
      })
    }
    if ((await plcData(config.plcUrl, did)).verificationMethods.atproto !== state.tempDid) {
      log('PLC: moving the signing key to a temporary key')
      await updatePlc(config.plcUrl, did, signer, data => ({ ...data, verificationMethods: { ...data.verificationMethods, atproto: state.tempDid } }))
    }
    save({ step: 'temp-key' })
  }

  const password = unwrapSecret(config.keySecret, state.password)
  const signIn = () => jfetch(xrpc(config.pds, 'com.atproto.server.createSession'), { body: { identifier: did, password } })
  let session
  if (!done('account')) {
    // A run that stopped after the account was created but before the step was saved finds
    // the account already there: try signing in first, and only then create it.
    session = state.attempted ? await signIn().catch(() => null) : null
    if (!session) {
      const temp = await keypairFromHex(unwrapSecret(config.keySecret, state.tempKey))
      const label = plan.handleLabel.replace(/[^a-z0-9-]/g, '').slice(0, 30) || 'member'
      const candidates = state.handle ? [state.handle] : [`${label}.${config.pdsHostname}`, `${label}-${did.slice(-4)}.${config.pdsHostname}`]
      save({ attempted: true })
      // The member's own address (given at enrolment) lets them sign in here with a mailed reset code. If this home
      // refuses it (for instance another account already uses it), the account is made with the invented address
      // as before, so the takeover itself never depends on it. The address is never logged.
      const invented = `member-${did.slice(-8)}@${config.memberEmailDomain}`
      let memberEmail = e.member_email ? unwrapSecret(config.keySecret, e.member_email) : null
      let failure
      for (const handle of candidates) {
        const { code } = await jfetch(xrpc(config.pds, 'com.atproto.server.createInviteCode'), {
          headers: { authorization: basic(config.adminPassword) }, body: { useCount: 1 },
        })
        const jwt = await serviceJwt({ iss: did, aud: `did:web:${config.pdsHostname}`, lxm: 'com.atproto.server.createAccount', keypair: temp })
        log(`Home: creating the account for ${handle}`)
        try {
          session = await jfetch(xrpc(config.pds, 'com.atproto.server.createAccount'), {
            headers: { authorization: `Bearer ${jwt}` },
            body: { did, handle, email: memberEmail ?? invented, password, inviteCode: code },
          })
          save({ step: 'account', handle, memberEmail: memberEmail ? 'used' : (e.member_email ? 'refused' : 'none') })
          break
        } catch (error) {
          failure = error
          if (memberEmail && !/handle/i.test(error.message)) {
            log('Home: this home refused the member email; creating the account with an invented address instead')
            memberEmail = null
            candidates.splice(candidates.indexOf(handle) + 1, 0, handle)
            continue
          }
          if (!/handle/i.test(error.message)) break
        }
      }
      if (!session) throw failure
    } else save({ step: 'account', handle: state.handle ?? session.handle })
  }
  session ??= await signIn()
  const auth = { authorization: `Bearer ${session.accessJwt}` }

  if (!done('public')) save({ step: 'public', publicRepo: await restorePublicRepo(ctx, { auth, dir, log }) })

  if (!done('identity')) {
    const recommended = await jfetch(xrpc(config.pds, 'com.atproto.identity.getRecommendedDidCredentials'), { headers: auth })
    const current = await plcDocument(config.plcUrl, did)
    // The operation may already have been accepted by a run that stopped before saving.
    if (new URL(pdsEndpoint(current)).origin !== new URL(config.publicPds).origin) {
      log('PLC: pointing the identity at this home')
      await updatePlc(config.plcUrl, did, signer, data => ({
        ...data,
        // Existing rotation keys keep their rank, so the member's own key stays first. The new
        // PDS refuses to activate unless its own rotation key is on the entry; it goes last.
        rotationKeys: ceilingChecked([...data.rotationKeys, ...recommended.rotationKeys.filter(key => !data.rotationKeys.includes(key))]),
        verificationMethods: recommended.verificationMethods,
        alsoKnownAs: recommended.alsoKnownAs,
        services: recommended.services,
      }))
    }
    save({ step: 'identity' })
  }
  if (!done('activated')) {
    await jfetch(xrpc(config.pds, 'com.atproto.server.activateAccount'), { headers: auth, method: 'POST' })
    save({ step: 'activated' })
  }
  if (!done('restored')) {
    const active = await signIn()
    const restored = await restore(ctx, { did, auth: { authorization: `Bearer ${active.accessJwt}` }, dir, records, manifest, allowedApps: plan.allowedApps, log })
    save({ step: 'restored', restored: { ...restored, publicRepo: state.publicRepo } })
  }
  // The chats come back after the profile, so a failure here leaves a takeover that can be run again (it resumes at
  // this step) without touching what is already restored.
  if (!done('chats')) {
    const active = await signIn()
    // --skip-chats hands the credentials over without the chats (the copy stays until the app acknowledges), for a
    // chat restore that keeps failing; the result then says `skipped`.
    const chats = skipChats ? { restored: false, skipped: true, records: 0 }
      : await restoreChats(ctx, { did, auth: { authorization: `Bearer ${active.accessJwt}` }, dir, log, chatState: e.chat_state })
    save({ step: 'chats', chats })
  }

  const doc = await plcDocument(config.plcUrl, did)
  if (new URL(pdsEndpoint(doc)).origin !== new URL(config.publicPds).origin) throw new Error('The identity does not point at this home after the update')
  const handle = state.handle
  const sealedCredentials = seal(JSON.parse(e.delivery_jwk), Buffer.from(JSON.stringify({ did, handle, password, pds: config.publicPds })), did)
  const sealed = sealedNames(dir)
  const result = {
    did, handle, pds: config.publicPds, completedAt: Date.now(), sealedCredentials,
    restored: state.restored, chats: state.chats, memberEmail: state.memberEmail ?? 'none', skippedApps: plan.skippedApps, sealedRecords: sealed, copyRev: manifest.rev, copySyncedAt: manifest.syncedAt,
  }
  store.update(did, { status: 'taken-over', takeover_result: JSON.stringify(result), takeover_state: null })
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* the snapshot is removed again on acknowledgement */ }
  log(`Takeover complete: ${did} now lives at ${config.publicPds} as ${handle}`)
  return { ...result, sealedCredentials: undefined }
}

// A PLC entry holds at most five rotation keys (@did-plc/lib rejects more); fail clearly before sending the operation.
const MAX_ROTATION_KEYS = 5
function ceilingChecked(keys) {
  if (keys.length > MAX_ROTATION_KEYS) throw new HttpError(409, `The PLC entry would exceed ${MAX_ROTATION_KEYS} rotation keys; remove unused keys with the member recovery key first`, 'TooManyKeys')
  return keys
}

// Undo a takeover that stopped before the identity moved: give the identity back its
// original signing key, remove the half-made account, and make the enrollment active again.
// Once the identity points here (step `identity` or later) the only way is forward.
export function abortTakeover(ctx, did) {
  return withMemberLock(ctx.config.dataDir, did, () => abortLocked(ctx, did))
}

async function abortLocked(ctx, did) {
  const { config, store } = ctx
  const e = store.get(did)
  if (!e || e.status !== 'takeover-running') throw new HttpError(409, 'No unfinished takeover for this identity', 'NotRunning')
  const state = e.takeover_state ? JSON.parse(e.takeover_state) : { step: 'start' }
  // Trust the PLC entry over the saved step: the identity operation may have been accepted
  // just before the process stopped.
  const doc = await plcDocument(config.plcUrl, did)
  if (['identity', 'activated', 'restored'].includes(state.step) || new URL(pdsEndpoint(doc)).origin === new URL(config.publicPds).origin) {
    throw new HttpError(409, 'The identity already moved here; resume with run instead', 'TooLate')
  }
  if (state.originalSigningKey) {
    const signer = await keypairFromHex(unwrapSecret(config.keySecret, e.rotation_key))
    await updatePlc(config.plcUrl, did, signer, data => ({ ...data, verificationMethods: { ...data.verificationMethods, atproto: state.originalSigningKey } }))
  }
  if (state.attempted || ['account', 'public'].includes(state.step)) {
    try {
      await jfetch(xrpc(config.pds, 'com.atproto.admin.deleteAccount'), { headers: { authorization: basic(config.adminPassword) }, body: { did } })
    } catch (error) {
      // An account that was never created is fine; anything else must stop the abort, or the
      // forgotten password would make the next run unable to sign in to the surviving account.
      if (error.status !== 404 && !/not found/i.test(error.message)) throw error
    }
  }
  for (const leftover of [`${store.dir(did)}.takeover`, `${store.dir(did)}.takeover.partial`]) fs.rmSync(leftover, { recursive: true, force: true })
  store.update(did, { status: 'active', takeover_state: null })
  return { aborted: true, signingKeyRestored: Boolean(state.originalSigningKey) }
}

async function restorePublicRepo(ctx, { auth, dir, log }) {
  const car = path.join(dir, 'repo.car')
  if (!fs.existsSync(car)) return false
  try {
    await jfetch(xrpc(ctx.config.pds, 'com.atproto.repo.importRepo'), { headers: { ...auth, 'content-type': 'application/vnd.ipld.car' }, body: fs.readFileSync(car), timeout: 60000 })
    return true
  } catch (error) {
    log(`Public repository not restored: ${error.message}`)
    return false
  }
}

async function ensureRestoreSpace(pds, { space, spaceType, skey, policy, headers, redactError = false }) {
  try {
    await jfetch(xrpc(pds, 'com.atproto.space.createSpace'), { headers, redactError, body: { spaceType, skey, policy } })
  } catch (error) {
    if (error.status !== 409 && error.status !== 400) throw error
    // A resumed takeover can find the Space already present. Check its policy before writing private records.
    const { policy: existing } = await jfetch(`${xrpc(pds, 'com.atproto.space.getSpace')}?${new URLSearchParams({ space })}`, { headers, redactError })
    const canonical = value => stable({ ...value, allowedApps: [...(value?.allowedApps ?? [])].sort() })
    if (canonical(existing) !== canonical(policy)) throw new Error('The existing Space policy does not match the restore policy')
  }
}

// The chat Space comes back with its records unchanged. Its policy names no app at all (`publicRead` false): only the
// owner, signed in through any app, reads it. The apps the profile is shared with are not named, and neither is the
// enrolling app, which reaches the Space as the owner's session. A backup chosen later is added by the owner's app.
// Nothing here logs a record or its content: only counts.
export async function restoreChats(ctx, { did, auth, dir, log, chatState = null }) {
  const { config } = ctx
  const copy = readChats(dir)
  // No chat copy means the member had no chat Space this backup could read: nothing to restore, no empty Space made.
  if (!copy) return { restored: false, records: 0 }
  const space = chatSpace(did)
  await ensureRestoreSpace(config.pds, { space, spaceType: CHAT_SPACE, skey: 'chats', policy: spacePolicy([]), headers: auth, redactError: true })
  const list = () => readSpaceRecords(cursor => {
    const query = new URLSearchParams({ space, repo: did, limit: '100', ...(cursor ? { cursor } : {}) })
    return jfetch(`${xrpc(config.pds, 'com.atproto.space.listRecords')}?${query}`, { headers: auth, redactError: true })
  }, MAX_CHAT_RECORDS, { maxPages: MAX_CHAT_PAGES, maxBytes: MAX_CHAT_BYTES })
  let imported = false
  if (copy.starFile) {
    try {
      await jfetch(xrpc(config.pds, 'com.atproto.space.importRepo'), { headers: { ...auth, 'content-type': 'application/vnd.dasl.star' }, body: fs.readFileSync(copy.starFile), timeout: 300000, redactError: true })
      imported = true
      log('Chat Space archive imported')
    } catch (error) {
      log(`Chat Space archive not imported, restoring the records one by one: ${String(error.message).slice(0, 120)}`)
    }
  }
  const same = (a, b) => contentDigest([a]) === contentDigest([b])
  const held = new Map((await list()).map(r => [`${r.collection}/${r.rkey}`, r]))
  let written = 0
  for (const record of copy.records) {
    const there = held.get(`${record.collection}/${record.rkey}`)
    if (there && same(there, record)) continue
    // One slow answer must not undo a long restore: three tries per record.
    for (let attempt = 1; ; attempt += 1) {
      try {
        await jfetch(xrpc(config.pds, 'com.atproto.space.putRecord'), { headers: auth, redactError: true, body: { space, repo: did, collection: record.collection, rkey: record.rkey, validate: false, record: record.value } })
        break
      } catch (error) {
        if (attempt === 3 || (error.status && error.status < 500 && error.status !== 429)) throw error
        await new Promise(resolve => setTimeout(resolve, 1000 * attempt))
      }
    }
    written += 1
  }
  const expected = new Set(copy.records.map(r => `${r.collection}/${r.rkey}`))
  let removed = 0
  for (const [key, item] of held) {
    if (expected.has(key)) continue
    await jfetch(xrpc(config.pds, 'com.atproto.space.deleteRecord'), { headers: auth, redactError: true, body: { space, repo: did, collection: item.collection, rkey: item.rkey } })
    removed += 1
  }
  // Complete or visible failure: the new Space must hold exactly the copy.
  const final = await list()
  if (final.length !== copy.records.length || contentDigest(final) !== contentDigest(copy.records)) {
    throw new Error(`The restored chat Space does not match the copy (${final.length} records, expected ${copy.records.length}); run the takeover again`)
  }
  log(`Chat Space restored: ${final.length} records`)
  // The age of what came back, so nobody calls an old copy fresh: `copyState` is `failed` when the last attempt to
  // refresh the copy had failed.
  return { restored: true, records: final.length, imported, written, removed, digest: contentDigest(final), copyRev: copy.manifest.rev, copySyncedAt: copy.manifest.syncedAt, copyState: chatState }
}

async function restore(ctx, { did, auth, dir, records, manifest, allowedApps, log }) {
  const { config } = ctx
  const out = { records: 0, blobs: 0 }
  const space = ownerSpace(did)
  await ensureRestoreSpace(config.pds, { space, spaceType: DATING_SPACE, skey: 'profile', policy: spacePolicy(allowedApps), headers: auth })
  // The beta can take a Space in whole (importRepo) for a same-identity move, so the archive the standby kept goes in
  // first. The records below are then only checked, and written one by one where one differs or is missing: that
  // path is also the whole restore when there is no archive or the import is refused.
  let imported = false
  const archive = path.join(dir, 'space.star')
  if (fs.existsSync(archive)) {
    try {
      await jfetch(xrpc(config.pds, 'com.atproto.space.importRepo'), {
        headers: { ...auth, 'content-type': 'application/vnd.dasl.star' }, body: fs.readFileSync(archive), timeout: 120000,
      })
      imported = true
      log('Space archive imported')
    } catch (error) {
      log(`Space archive not imported, restoring the records one by one: ${error.message}`)
    }
  }
  // Blobs go up right before the records that reference them: the alpha PDS collects a
  // blob that no record references.
  for (const item of manifest.blobs) {
    const response = await fetch(xrpc(config.pds, 'com.atproto.repo.uploadBlob'), {
      method: 'POST', headers: { ...auth, 'content-type': item.mime }, body: fs.readFileSync(path.join(dir, 'blobs', item.cid)),
      signal: AbortSignal.timeout(60000),
    })
    if (!response.ok) throw new Error(`Blob upload failed: HTTP ${response.status}`)
    const { blob } = await response.json()
    if (blob.ref.$link !== item.cid) throw new Error(`Blob ${item.cid} came back as ${blob.ref.$link}`)
    out.blobs += 1
  }
  const first = ['com.opendatingprotocol.profile']
  const sorted = [...records].sort((a, b) => Number(!first.includes(a.collection)) - Number(!first.includes(b.collection)))
  for (const record of sorted) {
    if (imported) {
      const query = new URLSearchParams({ space, repo: did, collection: record.collection, rkey: record.rkey })
      const held = await jfetch(`${xrpc(config.pds, 'com.atproto.space.getRecord')}?${query}`, { headers: auth }).catch(() => null)
      if (held && contentDigest([{ ...record, value: held.value }]) === contentDigest([record])) {
        out.records += 1
        continue
      }
      log(`${record.collection}/${record.rkey} differs after the archive import; writing it`)
    }
    await jfetch(xrpc(config.pds, 'com.atproto.space.putRecord'), {
      headers: auth, body: { space, repo: did, collection: record.collection, rkey: record.rkey, validate: false, record: record.value },
    })
    out.records += 1
  }
  // The new Space must hold exactly the copy's records. An archive that did not match them, or an import that took
  // effect although its answer was lost, can leave extra records behind: list everything and remove what is not in the copy.
  const expected = new Set(records.map(record => `${record.collection}/${record.rkey}`))
  const extras = []
  let cursor
  do {
    const query = new URLSearchParams({ space, repo: did, limit: '100', ...(cursor ? { cursor } : {}) })
    const page = await jfetch(`${xrpc(config.pds, 'com.atproto.space.listRecords')}?${query}`, { headers: auth })
    for (const item of page.records) if (!expected.has(`${item.collection}/${item.rkey}`)) extras.push(item)
    if (page.cursor && page.cursor === cursor) throw new Error('The new home repeats a page cursor')
    cursor = page.cursor
  } while (cursor)
  for (const item of extras) {
    log(`${item.collection}/${item.rkey} is not in the standby copy; removing it`)
    await jfetch(xrpc(config.pds, 'com.atproto.space.deleteRecord'), { headers: auth, body: { space, repo: did, collection: item.collection, rkey: item.rkey } })
  }
  out.removed = extras.length
  out.imported = imported
  return out
}
