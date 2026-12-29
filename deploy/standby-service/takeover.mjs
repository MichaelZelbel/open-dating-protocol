import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { HttpError, assertPublicHttps, b64u, classifyConnectionError, contentDigest, jfetch, recordedDownSince, spacePolicy, stable, takeoverAllowedApps, unwrapSecret, wrapSecret } from './common.mjs'
import { identityDeleted, keyOnIdentity, keypairFromHex, newRotationKey, pdsEndpoint, plcData, plcDocument, updatePlc } from './plc.mjs'
import { seal } from './seal.mjs'
import { CHAT_SPACE, DATING_SPACE, MAX_CHAT_BYTES, MAX_CHAT_PAGES, MAX_CHAT_RECORDS, chatSpace, ownerSpace, readSpaceRecords } from './space-read.mjs'
import { chatsWaiting, copyDamage, currentCopyPath, destroyCopy, giveToOwner, hasChatCopy, holdsCopy, installFolder, readChats, readCopy, readCopyManifest, sealedNames } from './store.mjs'
import { assessCopy, checkTakeoverAllowed, describeCopy, probeSeveralTimes, withMemberLock } from './takeover-guard.mjs'

const xrpc = (base, method) => `${base}/xrpc/${method}`
const basic = password => `Basic ${Buffer.from(`admin:${password}`).toString('base64')}`
const originOf = url => { try { return new URL(url).origin } catch { return null } }

// Headers for a call to this home's OWN PDS (`config.pds`, loopback), and to nothing else: the bypass key lifts the
// PDS's rate limits, so it must reach no other host and no log.
const homeHeaders = (config, authorization) => ({
  ...(authorization ? { authorization } : {}), ...(config.pdsRateLimitBypassKey ? { 'x-ratelimit-bypass': config.pdsRateLimitBypassKey } : {}),
})
const adminHeaders = config => homeHeaders(config, basic(config.adminPassword))
const memberHeaders = (config, session) => homeHeaders(config, `Bearer ${session.accessJwt}`)

// A call to this home's own PDS. A takeover writes record by record and can meet the PDS's limits (429). A short wait
// is waited out here; a longer one stops the run with what to do, and the next run goes on where this one stopped.
const LONGEST_WAIT_MS = 5 * 60 * 1000
async function homeFetch(url, { log = () => {}, ...options } = {}) {
  for (let waited = 0; ;) {
    try { return await jfetch(url, options) } catch (error) {
      if (error.status !== 429) throw error
      const wait = (error.retryAfterMs ?? 30000) + 1000
      waited += wait
      if (waited > LONGEST_WAIT_MS) {
        throw new HttpError(429, `This home's own PDS allows no more requests for now (${new URL(url).pathname}), free again in about ${Math.ceil(wait / 60000)} min. What is done is saved: run the same command again then, or set ODP_PDS_RATE_LIMIT_BYPASS_KEY for the operator command and run it again now.`, 'RateLimited')
      }
      log(`Home: too many requests, waiting ${Math.ceil(wait / 1000)} s`)
      await new Promise(resolve => setTimeout(resolve, wait))
    }
  }
}

// The account this identity has at this home, or null.
async function homeAccount(config, did) {
  try {
    return await homeFetch(`${xrpc(config.pds, 'com.atproto.admin.getAccountInfo')}?${new URLSearchParams({ did })}`, { headers: adminHeaders(config) })
  } catch (error) {
    if (error.code === 'NotFound' || error.status === 404) return null
    throw error
  }
}

// The steps of a takeover in their order; the last finished one is saved. The alpha PDS refuses createSpace and record
// writes on a deactivated account, so the private Space is restored after activation; the public repository goes in before.
const order = ['start', 'temp-key', 'account', 'public', 'identity', 'activated', 'restored', 'chats']
const reached = (state, step) => order.indexOf(state.step) >= order.indexOf(step)
const readState = e => (e.takeover_state ? JSON.parse(e.takeover_state) : { step: 'start' })

// The member's recovery key outranks this standby's key, so the PLC entry can change while a takeover is unfinished.
// Null when it is still what this run last saw or made, otherwise what happened to it. `homeBefore` is where the member
// lived when the run started; a run of an earlier version did not save it, the enrolment then says.
const homeBefore = (e, state) => originOf(state.originalPds ?? e.primary_pds)
function changedMeanwhile({ endpoint, signingKey }, e, state) {
  const before = homeBefore(e, state)
  if (before && originOf(endpoint) !== before) return new HttpError(409, `The identity now lives at ${originOf(endpoint)}, not at ${before} where this takeover began: the member moved it. Nothing was changed. Use abort to tidy up here.`, 'MovedAway')
  if (!state.tempDid || signingKey === state.tempDid) return null
  if (!reached(state, 'temp-key') && signingKey === state.originalSigningKey) return null
  return new HttpError(409, 'The signing key of the identity was changed by somebody else since this takeover began. Nothing was changed. Use abort to tidy up here.', 'IdentityChanged')
}
const entryOf = data => ({ endpoint: data.services?.atproto_pds?.endpoint, signingKey: data.verificationMethods?.atproto })
// For the operation itself: checked on the very entry the new operation is built on. PLC refuses it if one came between.
const unchanged = (data, e, state) => {
  const changed = changedMeanwhile(entryOf(data), e, state)
  if (changed) throw changed
  return data
}

// Handles to try at this home, best first. The PDS takes 3 to 18 characters before its own domain, so the second one
// leaves room for a suffix, and the last one is made from the identity alone.
function newHandles(oldHandle, did, hostname) {
  const label = (oldHandle ?? '').split('.')[0].toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/^-+/, '')
  const cut = length => label.slice(0, length).replace(/-+$/, '')
  const labels = [cut(18), `${cut(13) || 'member'}-${did.slice(-4)}`, `member-${did.slice(-11)}`]
  return labels.filter(item => item.length >= 3).map(item => `${item}.${hostname}`)
}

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
  const now = ctx.now?.() ?? Date.now()
  let e = store.get(did)
  // After `run --skip-chats` the account is handed over already, and only the chats are left to do.
  const chatsOnly = Boolean(e) && chatsWaiting(e, store.dir(did))
  if (!e || !(['active', 'takeover-running'].includes(e.status) || chatsOnly)) throw new HttpError(409, 'No active standby enrollment for this identity', 'NotEnrolled')
  if (!e.last_synced_at) throw new HttpError(409, 'The copy has never been synced', 'NoCopy')
  e = { ...e, primary_down_since: recordedDownSince(e, now, config.pollSeconds) }
  const state = chatsOnly && !e.takeover_state ? { step: 'restored' } : readState(e)
  const doc = await plcDocument(config.plcUrl, did)
  const data = await plcData(config.plcUrl, did)
  const resuming = e.status !== 'active'
  const here = originOf(pdsEndpoint(doc)) === originOf(config.publicPds)
  if (!resuming && here) throw new HttpError(409, 'The identity already lives on this home', 'AlreadyHere')
  // The recorded outage is one of the home where the last check found the member. It says nothing about another home.
  if (!resuming && e.primary_pds && originOf(e.primary_pds) !== originOf(pdsEndpoint(doc))) e.primary_down_since = null
  if (!here) {
    // Everything up to the moment the identity points here. The member may have used the recovery key meanwhile.
    if (reached(state, 'identity')) throw new HttpError(409, `The identity was moved here and now lives at ${originOf(pdsEndpoint(doc))}: the member moved it on. ${chatsOnly ? 'The chats of the copy cannot be restored here any more; the app can give them up.' : 'Use abort to tidy up here.'}`, 'MovedAway')
    const changed = resuming && changedMeanwhile({ endpoint: pdsEndpoint(doc), signingKey: data.verificationMethods?.atproto }, e, state)
    if (changed) throw changed
    if (!data.rotationKeys.includes(e.rotation_did)) throw new HttpError(409, `This standby no longer holds a rotation key for the identity.${resuming ? ' Use abort to tidy up here.' : ''}`, 'KeyMissing')
    // The takeover appends this home's own PDS key; refuse now rather than half-way through.
    if (data.rotationKeys.length >= MAX_ROTATION_KEYS) throw new HttpError(409, `The PLC entry already holds ${MAX_ROTATION_KEYS} rotation keys; remove an unused one with the member recovery key first`, 'TooManyKeys')
    // The PDS makes no second account for an identity, and the one that is there may hold the only copy of older chats.
    if (!reached(state, 'account') && !state.attempted) await assertNoAccount(config, did)
  }
  // Whether a takeover may start (home down long enough, copy current) is asked once: a resumed one has passed this and
  // put its copy aside. Before the identity moves it is still easy to undo, so there the home itself is looked at again.
  // Afterwards the member lives here, and the old home no longer matters.
  const limits = { now, minDownMs: config.minPrimaryDownMinutes * 60000, maxGapMs: config.maxCopyGapMinutes * 60000 }
  const probe = here ? null : await probePrimary(ctx, e, doc)
  let verdict
  if (resuming) {
    if (probe && probe.state !== 'down' && !force) {
      throw new HttpError(409, `The old home answers again (${probe.state === 'ok' ? 'its health check works' : probe.tls ? `TLS: ${probe.tls}` : `HTTP ${probe.status}`}), and this takeover stopped before it moved the identity. Undo it with abort: the member then goes on at the old home, which cannot sign for the identity until that is done. Use --force only if you are sure the old home will stay broken.`, 'PrimaryAlive')
    }
    verdict = { copy: assessCopy(e, limits), downForMs: e.primary_down_since == null ? null : now - e.primary_down_since }
  } else verdict = checkTakeoverAllowed({ probe, e, force, acceptOldCopy, ...limits })
  const reachable = probe ? probe.state !== 'down' : false
  const registry = (await jfetch(`${config.accountsOrigin}/v1/apps`)).apps
  const known = new Map(registry.map(app => [app.id, app.clientId]))
  const shared = JSON.parse(e.shared_apps)
  const skippedApps = shared.filter(id => !known.has(id))
  if (!known.has(e.app_id)) throw new HttpError(409, 'The enrolling app is not registered at this home', 'AppNotRegistered')
  // The enrolling app always keeps access, so the list is never empty (see spacePolicy).
  const allowedApps = takeoverAllowedApps(known, e.app_id, shared)
  return { e, state, chatsOnly, doc, data, here, reachable, probe, copy: verdict.copy, downForMs: verdict.downForMs, allowedApps, skippedApps, handles: newHandles(e.handle, did, config.pdsHostname) }
}

async function assertNoAccount(config, did) {
  let account
  try { account = await homeAccount(config, did) } catch (error) {
    if (classifyConnectionError(error).state !== 'down') throw error
    throw new HttpError(502, `This home's own PDS did not answer at ${config.pds}`, 'HomeUnavailable')
  }
  if (account) throw new HttpError(409, `This identity already has an account at this home (${account.handle}, ${account.deactivatedAt ? 'deactivated' : 'active'}) that no takeover made. It may hold chats that exist nowhere else, so nothing was changed. See "An older account at this home" in docs/STANDBY-HOME.md.`, 'AccountExists')
}

// One run at a time per member: a second takeover or abort for the same member fails at once and changes nothing.
// The lock dies with the process, so a run that was killed can be resumed by starting `run` again.
export function takeover(ctx, did, options = {}) {
  return withMemberLock(ctx.config.dataDir, did, () => takeoverLocked(ctx, did, options))
}

async function takeoverLocked(ctx, did, { force = false, acceptOldCopy = false, skipChats = false, skipPublicRepo = false, skipMedia = [], resetPassword = false, log = () => {} } = {}) {
  const { config, store } = ctx
  const plan = await takeoverPlan(ctx, did, { force, acceptOldCopy })
  log(describeCopy(plan.copy))
  const { e, state, chatsOnly, here } = plan
  const earlier = chatsOnly ? JSON.parse(e.takeover_result) : null
  const signer = await keypairFromHex(unwrapSecret(config.keySecret, e.rotation_key))
  // While only the chats are left, the member stays `taken-over`: the app has the account and may use it.
  const save = patch => { Object.assign(state, patch); store.update(did, { status: chatsOnly ? 'taken-over' : 'takeover-running', takeover_state: JSON.stringify(state) }) }
  const done = step => reached(state, step)
  // A run of an earlier version that skipped the chats kept no password: with --reset-password the account gets a new one.
  if (chatsOnly && !state.password) Object.assign(state, { password: wrapSecret(config.keySecret, b64u(randomBytes(24))), handle: earlier.handle, restored: earlier.restored, memberEmail: earlier.memberEmail })
  const live = store.dir(did)
  const dir = `${live}.takeover`
  assertKnownMedia(fs.existsSync(dir) ? dir : live, skipMedia)
  // Stop the poller from touching this member's copy, then work from a private snapshot so
  // a sync that was already running cannot swap files under the restore.
  if (e.status === 'active') save({ originalPds: originOf(pdsEndpoint(plan.doc)) })
  else log(`Going on after step "${state.step}"`)
  // A file that was named once stays left behind, also when this run stops later.
  const leftBehind = [...new Set([...(state.skipMedia ?? []), ...skipMedia])]
  if (leftBehind.length > (state.skipMedia?.length ?? 0)) save({ skipMedia: leftBehind })
  const chatsExpected = e.chat_records > 0
  // This command runs as root, and the service has to delete the snapshot later. One of an earlier version is still root's.
  if (fs.existsSync(dir)) giveToOwner(config.dataDir, dir)
  else {
    // Copy aside and rename, so an interrupted copy is never mistaken for a snapshot.
    // A sync that was already running can still swap the live directory for a moment, so retry.
    for (let attempt = 1; ; attempt += 1) {
      let whole = false
      try {
        fs.rmSync(`${dir}.partial`, { recursive: true, force: true })
        fs.cpSync(currentCopyPath(live), `${dir}.partial`, { recursive: true })
        // A sync swapping the directory mid-copy can mix two generations without an error.
        const damage = copyDamage(`${dir}.partial`, { chatsExpected })
        whole = !damage.records && !damage.chats && !damage.media.length
      } catch (error) { if (attempt === 4) throw error }
      // Still not whole at the fourth try: the copy itself is damaged, and the check below says what to do.
      if (whole || attempt === 4) break
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    giveToOwner(config.dataDir, `${dir}.partial`)
    installFolder(`${dir}.partial`, dir)
  }
  // Every byte is read before anything outside this standby changes: once the identity has moved there is no way back.
  const damage = copyDamage(dir, { chatsExpected })
  const moved = () => here || done('identity')
  if (damage.records || damage.chats) {
    if (moved()) log(`The ${damage.records ? 'profile' : 'chat'} records of the copy are damaged or missing; what can be read goes back`)
    else if (damage.records) throw new HttpError(409, `The profile records of the copy are damaged, so this standby cannot take the member over. ${whatIsSafe(state, false)} ${howToUndo(did)}`, 'CopyDamaged')
    else if (!skipChats) throw new HttpError(409, `The chats in the copy are damaged or missing (${e.chat_records} records were copied). ${whatIsSafe(state, false)} To hand the account over without the chats: node takeover-cli.mjs run ${did} --skip-chats. ${howToUndo(did)}`, 'CopyDamaged')
  }
  const { records: copied, manifest } = readCopy(dir)
  const records = leaveMediaOut(withoutPublished(copied), leftBehind)
  const [blobs, left] = [false, true].map(isLeft => manifest.blobs.filter(item => leftBehind.includes(item.cid) === isLeft))
  // `files` are entries of the manifest that cannot go back, and `reasonOf` says why for each of them.
  const mediaError = (files, reasonOf) => {
    const [what, without] = files.length === 1 ? ['A media file', 'this file'] : [`${files.length} media files`, 'these files']
    return new HttpError(409, `${what} of the copy cannot be put back: ${files.map(item => `${describeMedia(item, copied)} ${reasonOf(item)}`).join('; ')}. ${whatIsSafe(state, moved())} To go on without ${without}: node takeover-cli.mjs run ${did} ${files.map(item => `--skip-media ${item.cid}`).join(' ')}.${moved() ? '' : ` ${howToUndo(did)}`}`, 'MediaNotUsable')
  }
  const checkMedia = async () => {
    const limit = await blobLimit(config)
    const damaged = item => damage.media.some(({ cid }) => cid === item.cid)
    const unusable = blobs.filter(item => damaged(item) || item.size > limit)
    if (unusable.length) throw mediaError(unusable, item => (damaged(item) ? 'is damaged' : `is too large, this home takes at most ${limit} bytes (PDS_BLOB_UPLOAD_LIMIT)`))
  }
  if (!moved()) await checkMedia()

  if (!done('temp-key')) {
    // The old home cannot sign for the identity, so first point the identity's signing key
    // at a throwaway key the standby holds. The rotation key authorises this change.
    // The throwaway key and the original signing key are saved before the operation is sent,
    // so a run that dies after sending it can still finish or be aborted correctly.
    if (!state.tempKey) {
      const temp = await newRotationKey()
      const current = unchanged(await plcData(config.plcUrl, did), e, state)
      save({
        tempKey: wrapSecret(config.keySecret, temp.hex), tempDid: temp.did, originalSigningKey: current.verificationMethods.atproto,
        password: wrapSecret(config.keySecret, b64u(randomBytes(24))),
      })
    }
    if ((await plcData(config.plcUrl, did)).verificationMethods.atproto !== state.tempDid) {
      log('PLC: moving the signing key to a temporary key')
      await updatePlc(config.plcUrl, did, signer, data => ({ ...unchanged(data, e, state), verificationMethods: { ...data.verificationMethods, atproto: state.tempDid } }))
    }
    save({ step: 'temp-key' })
  }

  const password = unwrapSecret(config.keySecret, state.password)
  const createSession = () => homeFetch(xrpc(config.pds, 'com.atproto.server.createSession'), { headers: homeHeaders(config), log, body: { identifier: did, password } })
  // Sign in with the password this run made. The member may have reset it meanwhile, with a mail to their own address:
  // then this run, which can only finish as the member, sets its own password again. It does that only for an account
  // it made itself. Returns null when a creation was tried and there is no account.
  const signIn = async () => {
    try { return await createSession() } catch (error) {
      if (error.code === 'AuthFactorTokenRequired') {
        throw new HttpError(409, 'The member has switched on sign-in codes by mail for the account at this home, so this run cannot sign in. The member has to switch them off until the takeover is finished; then run again.', 'SignInCodeNeeded')
      }
      if (error.code !== 'AuthenticationRequired') throw error
      if (!await homeAccount(config, did)) {
        if (!done('account')) return null
        throw new HttpError(409, 'The account that this takeover made is no longer at this home. If the identity has not moved yet, use abort and start again.', 'AccountMissing')
      }
      // `attempted` alone, from a run of an earlier version, does not tell whose account it is.
      if (!done('account') && !state.noAccountBefore) await assertNoAccount(config, did)
      if (chatsOnly && !resetPassword) {
        throw new HttpError(409, 'The password that this standby handed over does not open the account any more: the app or the member changed it. Run again with --reset-password to set it back. Whoever uses the new password is then signed out, and the app has to fetch the takeover again.', 'PasswordChanged')
      }
      log('Home: the password of this takeover does not open the account any more, so the member has probably reset it. It is set back now. TELL THE MEMBER: the password they chose does not work any more; after the takeover they can reset it again.')
      save({ passwordReset: true })
      await homeFetch(xrpc(config.pds, 'com.atproto.admin.updateAccountPassword'), { headers: adminHeaders(config), log, body: { did, password } })
      return createSession()
    }
  }
  let session
  if (!done('account')) {
    // A run that stopped after the account was created but before the step was saved finds
    // the account already there: try signing in first, and only then create it.
    const memberEmail = e.member_email ? unwrapSecret(config.keySecret, e.member_email) : null
    session = state.attempted ? await signIn() : null
    if (session) {
      const used = memberEmail && session.email?.toLowerCase() === memberEmail.toLowerCase()
      save({ step: 'account', handle: session.handle, memberEmail: used ? 'used' : (memberEmail ? 'refused' : 'none') })
    } else session = await createAccount(ctx, { did, state, save, password, memberEmail, handles: plan.handles, log })
  }
  session ??= await signIn()
  const auth = memberHeaders(config, session)

  if (!done('public')) {
    if (skipPublicRepo) log('Public repository left out (--skip-public-repo)')
    save({ step: 'public', ...(skipPublicRepo ? { publicRepo: false, publicRepoSkipped: true } : { publicRepo: await restorePublicRepo(ctx, { auth, dir, log }) }) })
  }

  const recommended = await homeFetch(xrpc(config.pds, 'com.atproto.identity.getRecommendedDidCredentials'), { headers: auth, log })
  if (!done('identity')) {
    const current = await plcDocument(config.plcUrl, did)
    // The operation may already have been accepted by a run that stopped before saving.
    if (new URL(pdsEndpoint(current)).origin !== new URL(config.publicPds).origin) {
      log('PLC: pointing the identity at this home')
      await updatePlc(config.plcUrl, did, signer, data => ({
        ...unchanged(data, e, state),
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
  // Also for a run that goes on later: this home can sign for the member only while the identity carries its key.
  const homeKey = recommended.verificationMethods.atproto
  if (entryOf(await plcData(config.plcUrl, did)).signingKey !== homeKey) {
    throw new HttpError(409, `The identity points at this home but does not carry its signing key any more: somebody changed it with a recovery key. This home cannot sign for the member like that, so the takeover stops here. Set the signing key (verificationMethods.atproto) to ${homeKey} with the member's recovery key, then run again; or the member moves the identity elsewhere with that key, then use abort.`, 'SigningKeyChanged')
  }
  if (!done('activated')) {
    await homeFetch(xrpc(config.pds, 'com.atproto.server.activateAccount'), { headers: auth, method: 'POST', log })
    save({ step: 'activated' })
  }
  // Once the member has been in the account, what is there may be newer than the copy: then only what is missing goes in.
  if (!done('restored')) {
    if (here) await checkMedia()
    for (const item of left) log(`LEFT BEHIND: ${describeMedia(item, copied)}. The record goes back without it. Until the app deletes the copy, the file is ${path.join(live, 'blobs', item.cid)}`)
    const active = await signIn()
    const restored = await restore(ctx, { did, auth: memberHeaders(config, active), dir, records, blobs, mediaError, allowedApps: plan.allowedApps, merge: Boolean(state.passwordReset), log })
    const skippedMedia = left.map(({ cid, mime, size }) => ({ cid, mime, size, records: filesUsedBy(copied, cid) }))
    save({ step: 'restored', restored: { ...restored, ...(skippedMedia.length ? { skippedMedia } : {}), publicRepo: state.publicRepo, ...(state.publicRepoSkipped ? { publicRepoSkipped: true } : {}) } })
  }
  // The chats come back after the profile, so a failure here leaves a takeover that can be run again (it resumes at
  // this step) without touching what is already restored.
  // --skip-chats hands the credentials over without the chats, for a chat restore that keeps failing. The result then
  // says `skipped`, the state and the snapshot stay, and a later run does this step.
  const waiting = !done('chats') && skipChats && hasChatCopy(dir)
  if (!done('chats') && !waiting) {
    const active = await signIn()
    save({ chats: await restoreChats(ctx, { did, auth: memberHeaders(config, active), dir, log, chatState: e.chat_state, merge: chatsOnly || Boolean(state.passwordReset) }), step: 'chats' })
  }
  const chats = waiting ? { restored: false, skipped: true, records: 0, waiting: e.chat_records } : state.chats

  const doc = await plcDocument(config.plcUrl, did)
  if (originOf(pdsEndpoint(doc)) !== originOf(config.publicPds)) throw new Error('The identity does not point at this home after the update')
  const handle = state.handle
  const sealedCredentials = seal(JSON.parse(e.delivery_jwk), Buffer.from(JSON.stringify({ did, handle, password, pds: config.publicPds })), did)
  const sealed = sealedNames(dir)
  const result = {
    did, handle, pds: config.publicPds, completedAt: earlier?.completedAt ?? Date.now(), sealedCredentials,
    restored: state.restored, chats, memberEmail: state.memberEmail ?? 'none', skippedApps: earlier?.skippedApps ?? plan.skippedApps, sealedRecords: sealed, copyRev: manifest.rev, copySyncedAt: manifest.syncedAt,
    ...(state.passwordReset ? { passwordReset: true } : {}),
  }
  store.update(did, { status: 'taken-over', takeover_result: JSON.stringify(result), takeover_state: waiting ? JSON.stringify(state) : null })
  if (waiting) log(`Takeover complete WITHOUT THE CHATS: ${e.chat_records} chat records exist only in this standby's copy now. Use run again to restore them. Until then the app can delete the copy only by giving the chats up.`)
  else try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* the snapshot is removed again on acknowledgement */ }
  log(`Takeover complete: ${did} now lives at ${config.publicPds} as ${handle}`)
  return { ...result, sealedCredentials: undefined }
}

// The largest file this home takes, as it says itself. A home that does not say is not held back for that.
async function blobLimit(config) {
  try {
    const { blobUploadLimit } = await jfetch(xrpc(config.pds, 'com.atproto.server.describeServer'), { headers: homeHeaders(config) })
    return blobUploadLimit > 0 ? blobUploadLimit : Infinity
  } catch { return Infinity }
}

// A mistyped file name must not start a takeover, so it is refused before anything else.
function assertKnownMedia(dir, cids) {
  if (!cids.length) return
  let blobs
  try { ({ blobs } = readCopyManifest(dir)) } catch { return /* a damaged copy is reported by the check that follows */ }
  const unknown = cids.filter(cid => !blobs.some(item => item.cid === cid))
  if (unknown.length) throw new HttpError(400, `The copy has no media file ${unknown.join(', ')}. Nothing was changed.`, 'UnknownMedia')
}

const isFile = value => value?.$type === 'blob' && typeof value.ref?.$link === 'string'
const filesIn = value => (isFile(value) ? [value.ref.$link] : value && typeof value === 'object' ? Object.values(value).flatMap(filesIn) : [])
const filesUsedBy = (records, cid) => records.filter(record => filesIn(record.value).includes(cid)).map(keyOf)
const describeMedia = ({ cid, mime, size }, records) => `${cid} (${mime}, ${size} bytes) of ${filesUsedBy(records, cid).join(', ') || 'no record'}`

// For the messages of a run that cannot go on: what the operator can rely on, and the way back while there is one.
const whatIsSafe = (state, moved) => (moved ? 'The member\'s account is live at this home, and everything done so far is saved.'
  : state.tempDid ? 'The identity has not moved yet.' : 'Nothing was changed outside this standby.')
const howToUndo = did => `To undo: node takeover-cli.mjs abort ${did}. If the old home answers again, the standby then makes its copy anew.`

// The records without the media files that are left behind. This is needed because the home refuses a single record that
// names a file it does not hold, and because a record with a dead file in it could never be backed up or moved again.
// In a list the entry goes with its file (a picture with its description, a video with its poster), except captions,
// which a video can do without. A list with nothing left goes too, and so does the `...Kind` beside a file.
export function leaveMediaOut(records, cids) {
  const without = (value, inList) => {
    if (isFile(value)) return cids.includes(value.ref.$link) ? undefined : value
    if (Array.isArray(value)) {
      const kept = value.map(item => without(item, true)).filter(item => item !== undefined)
      return kept.length || !value.length ? kept : undefined
    }
    if (!value || typeof value !== 'object') return value
    const kept = Object.entries(value).map(([key, item]) => [key, without(item, false)])
    const lost = kept.filter(([, item]) => item === undefined).map(([key]) => key)
    if (inList && lost.some(key => isFile(value[key]) && key !== 'captions')) return undefined
    return Object.fromEntries(kept.filter(([key]) => !lost.includes(key) && !lost.some(name => key === `${name}Kind`)))
  }
  return cids.length ? records.map(record => ({ ...record, value: without(record.value, false) })) : records
}

// Make the account at this home, still deactivated. Everything that proves it is this run's own account is saved before
// the request is sent, and taken back when the home refuses, so an abort never deletes an account it did not make.
async function createAccount(ctx, { did, state, save, password, memberEmail, handles, log }) {
  const { config } = ctx
  const temp = await keypairFromHex(unwrapSecret(config.keySecret, state.tempKey))
  // The member's own address (given at enrolment) lets them sign in here with a mailed reset code. If this home
  // refuses it (for instance another account already uses it), the account is made with the invented address
  // as before, so the takeover itself never depends on it. The address is never logged.
  let email = memberEmail
  const refusedNames = []
  for (const handle of handles) {
    for (;;) {
      await assertNoAccount(config, did)
      const { code } = await homeFetch(xrpc(config.pds, 'com.atproto.server.createInviteCode'), { headers: adminHeaders(config), log, body: { useCount: 1 } })
      const jwt = await serviceJwt({ iss: did, aud: `did:web:${config.pdsHostname}`, lxm: 'com.atproto.server.createAccount', keypair: temp })
      log(`Home: creating the account for ${handle}`)
      save({ attempted: true, noAccountBefore: true })
      try {
        const session = await homeFetch(xrpc(config.pds, 'com.atproto.server.createAccount'), {
          headers: homeHeaders(config, `Bearer ${jwt}`), log,
          body: { did, handle, email: email ?? `member-${did.slice(-8)}@${config.memberEmailDomain}`, password, inviteCode: code },
        })
        save({ step: 'account', handle, memberEmail: email ? 'used' : (memberEmail ? 'refused' : 'none') })
        return session
      } catch (error) {
        // No answer, or a failure inside the home: the account may exist. The next run finds out by signing in.
        if (!error.answered || error.status >= 500) throw error
        save({ attempted: false, noAccountBefore: false })
        // The home repeats the address in its answer; it goes no further than this.
        const reason = error.message.replace(/\S+@\S+/g, '(address)')
        if (/already exists/i.test(reason)) {
          throw new HttpError(409, `This home refuses the account although it lists none for this identity (${reason}): files of an older account were left behind. See "An older account at this home" in docs/STANDBY-HOME.md; abort undoes this takeover.`, 'LeftoverAccount')
        }
        if (error.status !== 400) throw new HttpError(error.status, reason, error.code)
        if (/handle/i.test(reason)) { refusedNames.push(handle); break }
        if (!email) throw new HttpError(400, reason, error.code)
        log('Home: this home refused the member email; creating the account with an invented address instead')
        email = null
      }
    }
  }
  throw new HttpError(409, `This home refused every handle: ${refusedNames.join(', ')}`, 'NoHandle')
}

// A PLC entry holds at most five rotation keys (@did-plc/lib rejects more); fail clearly before sending the operation.
const MAX_ROTATION_KEYS = 5
function ceilingChecked(keys) {
  if (keys.length > MAX_ROTATION_KEYS) throw new HttpError(409, `The PLC entry would exceed ${MAX_ROTATION_KEYS} rotation keys; remove unused keys with the member recovery key first`, 'TooManyKeys')
  return keys
}

// Undo a takeover that stopped before the identity moved: give the identity back its
// original signing key, remove the half-made account, and make the enrollment active again.
// Once the identity points here (step `identity` or later) the only way is forward, unless the member has moved it on.
// What to do is decided from the PLC entry as it is now, never from the saved step alone: the member may have rescued
// the identity with the recovery key, and then nothing outside this home is touched.
export function abortTakeover(ctx, did) {
  return withMemberLock(ctx.config.dataDir, did, () => abortLocked(ctx, did))
}

async function abortLocked(ctx, did) {
  const { config, store } = ctx
  const e = store.get(did)
  if (!e || e.status !== 'takeover-running') throw new HttpError(409, 'No unfinished takeover for this identity', 'NotRunning')
  const state = readState(e)
  const data = await plcData(config.plcUrl, did).catch(error => { if (!identityDeleted(error)) throw error; return null })
  const { endpoint, signingKey } = entryOf(data ?? {})
  // The identity operation may have been accepted just before the process stopped, so `public` counts as well.
  if (originOf(endpoint) === originOf(config.publicPds) && reached(state, 'public')) {
    throw new HttpError(409, 'The identity already moved here; resume with run instead', 'TooLate')
  }
  const notes = []
  const before = homeBefore(e, state)
  const moved = Boolean(before) && originOf(endpoint) !== before
  let signingKeyRestored = Boolean(state.originalSigningKey) && signingKey === state.originalSigningKey
  if (!data) notes.push('The identity was deleted, so there is nothing to give back. remove deletes what this standby holds for this member.')
  else if (state.tempDid && signingKey === state.tempDid && !moved && data.rotationKeys.includes(e.rotation_did)) {
    const signer = await keypairFromHex(unwrapSecret(config.keySecret, e.rotation_key))
    await updatePlc(config.plcUrl, did, signer, current => ({ ...unchanged(current, e, state), verificationMethods: { ...current.verificationMethods, atproto: state.originalSigningKey } }))
    signingKeyRestored = true
    notes.push('The identity has its original signing key again.')
  } else if (state.tempDid && !signingKeyRestored) {
    const where = moved ? `The identity lives at ${originOf(endpoint) ?? 'no home'} now` : 'The identity was changed by somebody else'
    notes.push(`${where}, so it was left as it is.${signingKey === state.tempDid ? ` It still carries the temporary signing key of this takeover. Only the member's recovery key can change that; the signing key before the takeover was ${state.originalSigningKey}.` : ''}`)
  }
  const account = state.attempted || reached(state, 'account') ? await removeOwnAccount(config, did, state, notes) : 'none'
  for (const leftover of [`${store.dir(did)}.takeover`, `${store.dir(did)}.takeover.partial`]) fs.rmSync(leftover, { recursive: true, force: true })
  // A recorded outage belongs to the home the member has left.
  // Without a known revision the next check reads everything again, and fetches a file again that was damaged here.
  store.update(did, { status: 'active', takeover_state: null, last_rev: null, ...(moved ? { primary_down_since: null, primary_down_seen_at: null } : {}) })
  return { aborted: true, signingKeyRestored, account, notes }
}

// Delete everything this standby holds for a member, for the case that their app cannot do it. `force`: also when an app
// may still count on it. The service goes on running meanwhile. It writes no copy for a member marked `removing`, and
// the mark stays until everything is gone, so a removal that failed can be repeated.
export function removeMember(ctx, did, options) {
  return withMemberLock(ctx.config.dataDir, did, () => removeLocked(ctx, did, options))
}

async function removeLocked({ config, store }, did, { force = false } = {}) {
  const e = store.get(did)
  const dir = store.dir(did)
  if (!e && !holdsCopy(dir)) throw new HttpError(404, 'This standby holds nothing for this identity', 'NotEnrolled')
  if (e?.status === 'takeover-running') throw new HttpError(409, `A takeover of this member is not finished. Undo it first with abort ${did}, or finish it with run ${did}.`, 'TakeoverRunning')
  const goneForGood = `Only if that app is gone for good: remove ${did} --force deletes it all the same.`
  if (e?.status === 'taken-over' && !force) {
    throw new HttpError(409, `This account was taken over, and its app has not confirmed yet that it has everything. ${chatsWaiting(e, dir) ? 'The chats were not restored, so the copy here is the only one. ' : ''}The app deletes the copy itself when it confirms. ${goneForGood}`, 'NotAcknowledged')
  }
  const keyStays = Boolean(e) && e.status !== 'taken-over' && await keyOnIdentity(config.plcUrl, e)
  if (keyStays && !force) throw new HttpError(409, `The identity still carries the key of this standby, so the member's app counts on this backup. The app ends it: it takes the key off the identity and then removes the backup. ${goneForGood}`, 'KeyStillInPlc')
  if (e) store.update(did, { status: 'removing' })
  let deleted
  try {
    deleted = destroyCopy(dir)
    // The service may have been writing a copy at the moment of the mark. Then something is there again a little later.
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, 500))
      if (!holdsCopy(dir)) break
      destroyCopy(dir)
    }
  } catch (error) {
    throw new HttpError(500, `The copy could not be deleted completely (${error.message}). Nothing new is copied for this member; run the same command again.`, 'DeleteFailed')
  }
  store.remove(did)
  store.recordRemoval(did)
  return { removed: true, did, deleted, ...(keyStays ? { note: `The identity still lists the key ${e.rotation_did}. This standby has deleted it, so nobody can use it any more; the member's recovery key can take it off the list.` } : {}) }
}

// Delete the account of an aborted takeover, but only when it is surely this run's own and was never in use: the
// password of this run opens it, and it was never activated. Returns `deleted`, `kept` or `none`.
async function removeOwnAccount(config, did, state, notes) {
  const account = await homeAccount(config, did)
  if (!account) return 'none'
  const keep = reason => {
    notes.push(`The account ${account.handle} at this home was kept: ${reason}. Look at it before you delete it by hand; until then no new takeover to this home is possible.`)
    return 'kept'
  }
  if (reached(state, 'identity') || !account.deactivatedAt) return keep('it was live, so it can hold something the member wrote')
  try {
    await homeFetch(xrpc(config.pds, 'com.atproto.server.createSession'), { headers: homeHeaders(config), body: { identifier: did, password: unwrapSecret(config.keySecret, state.password) } })
  } catch (error) {
    if (!['AuthenticationRequired', 'AuthFactorTokenRequired'].includes(error.code)) throw error
    return keep('the password of this takeover does not open it, so it may not be the account this takeover made')
  }
  await homeFetch(xrpc(config.pds, 'com.atproto.admin.deleteAccount'), { headers: adminHeaders(config), body: { did } })
  return 'deleted'
}

// A failure stops the run: the identity has not moved yet, so it can be run again or aborted. Going on would end with
// the copy deleted, and with it the only public repository there is.
async function restorePublicRepo(ctx, { auth, dir, log }) {
  const car = path.join(dir, 'repo.car')
  if (!fs.existsSync(car)) return false
  try {
    await homeFetch(xrpc(ctx.config.pds, 'com.atproto.repo.importRepo'), { headers: { ...auth, 'content-type': 'application/vnd.ipld.car' }, body: fs.readFileSync(car), timeout: 60000, log })
    return true
  } catch (error) {
    throw Object.assign(new Error(`The public repository was not restored: ${error.message}. The identity has not moved yet: run again, undo with abort, or go on without the public repository with --skip-public-repo (it is then lost when the app deletes the copy).`, { cause: error }), { code: error.code })
  }
}

// Two policies are the same when the home acts the same on them. The home adds the four fields below to what it stores.
// A list of apps that is left out is something else than an empty one: it means any app.
function samePolicy(a, b) {
  const canonical = value => stable({
    publicRead: false, publicWrite: false, publishPolicy: false, publishMembers: false, ...value,
    allowedApps: Array.isArray(value?.allowedApps) ? [...new Set(value.allowedApps)].sort() : 'any app',
  })
  return canonical(a) === canonical(b)
}

// Make the Space, or take the one that is there. Returns true when it was there already. A Space of an earlier run can
// have another policy (the shared apps or the registered apps changed since), so it gets the intended one before any
// record is written. `keepPolicy`: the member uses the Space already, and its policy is theirs.
async function ensureRestoreSpace(pds, { space, spaceType, skey, policy, headers, redactError = false, keepPolicy = false, log }) {
  try {
    await homeFetch(xrpc(pds, 'com.atproto.space.createSpace'), { headers, redactError, log, body: { spaceType, skey, policy } })
    return false
  } catch (error) {
    if (error.status !== 409 && error.status !== 400) throw error
    const current = async () => (await homeFetch(`${xrpc(pds, 'com.atproto.space.getSpace')}?${new URLSearchParams({ space })}`, { headers, redactError, log })).policy
    if (samePolicy(await current(), policy)) return true
    if (keepPolicy) { log?.('The Space has a policy of its own by now; it stays'); return true }
    log?.('The Space of an earlier run has another policy; setting the intended one first')
    await homeFetch(xrpc(pds, 'com.atproto.space.updateSpace'), { headers, redactError, log, body: { space, policy } })
    if (!samePolicy(await current(), policy)) throw new Error('The existing Space policy does not match the restore policy')
    return true
  }
}

// The records a home writes itself from a Space's policy and member list. The old home's are in the copy, but this home
// takes them from nobody: it writes its own when the policy asks for it. A restore neither writes nor compares them.
const PUBLISHED_COLLECTIONS = ['com.atproto.space.policy', 'com.atproto.memberspace.member']
const withoutPublished = records => records.filter(record => !PUBLISHED_COLLECTIONS.includes(record.collection))

// Every record this home holds in one of the member's Spaces, except those it writes itself.
const heldRecords = async (config, { space, did, headers, redactError, log }) => withoutPublished(await readSpaceRecords(cursor => {
  const query = new URLSearchParams({ space, repo: did, limit: '100', ...(cursor ? { cursor } : {}) })
  return homeFetch(`${xrpc(config.pds, 'com.atproto.space.listRecords')}?${query}`, { headers, redactError, log })
}, MAX_CHAT_RECORDS, { maxPages: MAX_CHAT_PAGES, maxBytes: MAX_CHAT_BYTES }))
const keyOf = record => `${record.collection}/${record.rkey}`
const same = (a, b) => contentDigest([a]) === contentDigest([b])

// The chat Space comes back with its records unchanged. Its policy names no app at all (`publicRead` false): only the
// owner, signed in through any app, reads it. The apps the profile is shared with are not named, and neither is the
// enrolling app, which reaches the Space as the owner's session. A backup chosen later is added by the owner's app.
// Nothing here logs a record or its content: only counts.
// `merge`: the member has been in the account since. Then only the records that are missing go in; nothing that is
// there is changed or removed, and a Space that is there keeps its policy, because both are newer than the copy.
export async function restoreChats(ctx, { did, auth, dir, log, chatState = null, merge = false }) {
  const { config } = ctx
  const copy = readChats(dir)
  // No chat copy means the member had no chat Space this backup could read: nothing to restore, no empty Space made.
  if (!copy) return { restored: false, records: 0 }
  const space = chatSpace(did)
  const existed = await ensureRestoreSpace(config.pds, { space, spaceType: CHAT_SPACE, skey: 'chats', policy: spacePolicy([]), headers: auth, redactError: true, keepPolicy: merge, log })
  const list = () => heldRecords(config, { space, did, headers: auth, redactError: true, log })
  let imported = false
  // An archive replaces everything in the Space, so it is only for one that nobody has used yet.
  if (copy.starFile && !(merge && existed)) {
    try {
      await homeFetch(xrpc(config.pds, 'com.atproto.space.importRepo'), { headers: { ...auth, 'content-type': 'application/vnd.dasl.star' }, body: fs.readFileSync(copy.starFile), timeout: 300000, redactError: true, log })
      imported = true
      log('Chat Space archive imported')
    } catch (error) {
      if (error.code === 'RateLimited') throw error
      log(`Chat Space archive not imported, restoring the records one by one: ${String(error.message).slice(0, 120)}`)
    }
  }
  const records = withoutPublished(copy.records)
  const held = new Map((await list()).map(r => [keyOf(r), r]))
  let written = 0
  let kept = 0
  for (const record of records) {
    const there = held.get(keyOf(record))
    if (there && same(there, record)) continue
    if (there && merge) { kept += 1; continue }
    // One slow answer must not undo a long restore: three tries per record.
    for (let attempt = 1; ; attempt += 1) {
      try {
        await homeFetch(xrpc(config.pds, 'com.atproto.space.putRecord'), { headers: auth, redactError: true, log, body: { space, repo: did, collection: record.collection, rkey: record.rkey, validate: false, record: record.value } })
        break
      } catch (error) {
        if (attempt === 3 || (error.status && error.status < 500)) throw error
        await new Promise(resolve => setTimeout(resolve, 1000 * attempt))
      }
    }
    written += 1
  }
  const expected = new Set(records.map(keyOf))
  let removed = 0
  for (const [key, item] of held) {
    if (merge || expected.has(key)) continue
    await homeFetch(xrpc(config.pds, 'com.atproto.space.deleteRecord'), { headers: auth, redactError: true, log, body: { space, repo: did, collection: item.collection, rkey: item.rkey } })
    removed += 1
  }
  // Complete or visible failure: the new Space must hold exactly the copy, or with `merge` every record of the copy.
  let final = await list()
  if (merge) final = final.filter(record => expected.has(keyOf(record)))
  if (final.length !== records.length || (!merge && contentDigest(final) !== contentDigest(records))) {
    throw new Error(`The restored chat Space does not match the copy (${final.length} records, expected ${records.length}); run the takeover again`)
  }
  log(`Chat Space restored: ${final.length} records${merge ? `, ${kept} of them kept as the member changed them` : ''}`)
  // The age of what came back, so nobody calls an old copy fresh: `copyState` is `failed` when the last attempt to
  // refresh the copy had failed.
  return { restored: true, records: final.length, imported, written, removed, ...(merge ? { kept } : {}), digest: contentDigest(final), copyRev: copy.manifest.rev, copySyncedAt: copy.manifest.syncedAt, copyState: chatState }
}

// `merge` as in restoreChats.
async function restore(ctx, { did, auth, dir, records, blobs, mediaError, allowedApps, merge = false, log }) {
  const { config } = ctx
  const out = { records: 0, blobs: 0 }
  const space = ownerSpace(did)
  const existed = await ensureRestoreSpace(config.pds, { space, spaceType: DATING_SPACE, skey: 'profile', policy: spacePolicy(allowedApps), headers: auth, keepPolicy: merge, log })
  // The beta can take a Space in whole (importRepo) for a same-identity move, so the archive the standby kept goes in
  // first. The records below are then only checked, and written one by one where one differs or is missing: that
  // path is also the whole restore when there is no archive or the import is refused.
  let imported = false
  const archive = path.join(dir, 'space.star')
  if (fs.existsSync(archive) && !(merge && existed)) {
    try {
      await homeFetch(xrpc(config.pds, 'com.atproto.space.importRepo'), {
        headers: { ...auth, 'content-type': 'application/vnd.dasl.star' }, body: fs.readFileSync(archive), timeout: 120000, log,
      })
      imported = true
      log('Space archive imported')
    } catch (error) {
      if (error.code === 'RateLimited') throw error
      log(`Space archive not imported, restoring the records one by one: ${error.message}`)
    }
  }
  // Blobs go up right before the records that reference them: the alpha PDS collects a
  // blob that no record references.
  for (const item of blobs) {
    let answer
    try {
      answer = await homeFetch(xrpc(config.pds, 'com.atproto.repo.uploadBlob'), {
        headers: { ...auth, 'content-type': item.mime }, body: fs.readFileSync(path.join(dir, 'blobs', item.cid)), timeout: 60000, log,
      })
    } catch (error) {
      if (error.code === 'RateLimited') throw error
      throw mediaError([item], () => `was not taken by this home (${error.message}); run again to try once more`)
    }
    if (answer.blob.ref.$link !== item.cid) throw mediaError([item], () => `came back from this home as ${answer.blob.ref.$link}`)
    out.blobs += 1
  }
  const first = ['com.opendatingprotocol.profile']
  const sorted = [...records].sort((a, b) => Number(!first.includes(a.collection)) - Number(!first.includes(b.collection)))
  const theirs = merge ? new Map((await heldRecords(config, { space, did, headers: auth, log })).map(r => [keyOf(r), r])) : null
  for (const record of sorted) {
    if (theirs?.has(keyOf(record))) {
      out.records += 1
      if (!same(theirs.get(keyOf(record)), record)) out.kept = (out.kept ?? 0) + 1
      continue
    }
    if (imported) {
      const query = new URLSearchParams({ space, repo: did, collection: record.collection, rkey: record.rkey })
      const held = await homeFetch(`${xrpc(config.pds, 'com.atproto.space.getRecord')}?${query}`, { headers: auth, log }).catch(error => {
        if (error.code === 'RateLimited') throw error
        return null
      })
      if (held && contentDigest([{ ...record, value: held.value }]) === contentDigest([record])) {
        out.records += 1
        continue
      }
      log(`${record.collection}/${record.rkey} differs after the archive import; writing it`)
    }
    await homeFetch(xrpc(config.pds, 'com.atproto.space.putRecord'), {
      headers: auth, log, body: { space, repo: did, collection: record.collection, rkey: record.rkey, validate: false, record: record.value },
    })
    out.records += 1
  }
  // The new Space must hold exactly the copy's records. An archive that did not match them, or an import that took
  // effect although its answer was lost, can leave extra records behind: list everything and remove what is not in the copy.
  const expected = new Set(records.map(keyOf))
  const extras = merge ? [] : (await heldRecords(config, { space, did, headers: auth, log })).filter(item => !expected.has(keyOf(item)))
  for (const item of extras) {
    log(`${keyOf(item)} is not in the standby copy; removing it`)
    await homeFetch(xrpc(config.pds, 'com.atproto.space.deleteRecord'), { headers: auth, log, body: { space, repo: did, collection: item.collection, rkey: item.rkey } })
  }
  out.removed = extras.length
  out.imported = imported
  return out
}
