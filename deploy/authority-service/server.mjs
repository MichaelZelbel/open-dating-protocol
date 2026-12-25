import http from 'node:http'
import https from 'node:https'
import fs from 'node:fs'
import dns from 'node:dns/promises'
import net from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { P256Keypair } from '@atproto/crypto'
import { createSpaceSigHeaders, isP256DidKey, parseSpaceToken, verifySpaceToken, spaceHostAud } from '@atproto/space'
import { appSettingsReader, feedTokenPolicy, notifyWebhooks, originPolicy } from './apps-config.mjs'
import { membershipStore } from './membership-store.mjs'
import { ownerProfileSpace, profileAppRegistry, profileDirectory, ProfileDirectoryError, resolveProfileSharing } from './profile-directory.mjs'
import { checkIntimateAccess, intimateAccessMethod, intimateAccessReplayStore, intimateManager, intimateSpaceOwner, IntimateAccessError } from './intimate-access.mjs'

const config = {
  port: Number(process.env.ODP_ADMISSION_PORT || 31342),
  pds: process.env.ODP_PDS_URL || 'http://127.0.0.1:31338',
  publicPds: process.env.ODP_PUBLIC_PDS_URL || 'https://pds.opendatingprotocol.com',
  accountsOrigin: process.env.ODP_ACCOUNTS_ORIGIN || 'https://accounts.opendatingprotocol.com',
  space: process.env.ODP_SPACE_URI,
  authorityDid: process.env.ODP_SPACE_AUTHORITY_DID,
  authorityHandle: process.env.ODP_SPACE_AUTHORITY_HANDLE || 'authority.pds.opendatingprotocol.com',
  authorityPassword: process.env.ODP_SPACE_AUTHORITY_PASSWORD,
  adminPassword: process.env.PDS_ADMIN_PASSWORD,
  db: process.env.ODP_ADMISSION_DB || '/var/lib/open-dating-protocol/admission/admission.sqlite',
  partnersFile: process.env.ODP_PARTNERS_FILE || '/var/lib/open-dating-protocol/admission/partners.json',
  plcUrl: process.env.ODP_PLC_URL || 'https://plc.directory',
  labWriterPds: process.env.ODP_LAB_WRITER_PDS_URL,
}
for (const name of ['space', 'authorityDid', 'authorityPassword', 'adminPassword']) {
  if (!config[name]) throw new Error(`Missing ${name}`)
}
if (!config.space.startsWith(`at:space/${config.authorityDid}/`)) throw new Error('Space authority mismatch')
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(config.pds)) throw new Error('PDS admin endpoint must be loopback')
if(config.plcUrl!=='https://plc.directory' &&
    !(process.env.ODP_ALLOW_LOCAL_PLC==='true' && /^http:\/\/127\.0\.0\.1:\d+$/.test(config.plcUrl))){
  throw Error('PLC directory must be public or an explicitly enabled local lab')
}
if(config.labWriterPds && !(process.env.ODP_ALLOW_LOCAL_PLC==='true' &&
    /^http:\/\/127\.0\.0\.1:\d+$/.test(config.labWriterPds))){
  throw Error('A writer PDS override is only allowed in the isolated local lab')
}
const readApps=appSettingsReader({env:process.env,file:config.partnersFile,fs})
const {partners,defaultAppId}=readApps(console.error)
// An unreadable file refuses requests rather than falling back to an old list or to a legacy app.
function currentAppSettings(){
  try{return readApps(()=>{})}
  catch(error){
    console.error('Partners file could not be read',error.message)
    throw new ApiError(503,'The list of dating clients could not be read')
  }
}
function currentPartners(){return currentAppSettings().partners}

const db = new DatabaseSync(config.db)
db.exec(`CREATE TABLE IF NOT EXISTS issuances (sub TEXT NOT NULL, issued_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS admissions (sub TEXT PRIMARY KEY, did TEXT UNIQUE NOT NULL, admitted_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active');
CREATE TABLE IF NOT EXISTS used_tokens (jti_hash TEXT PRIMARY KEY, used_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pending_admissions (sub TEXT PRIMARY KEY, did TEXT UNIQUE NOT NULL, jti_hash TEXT UNIQUE NOT NULL, started_at INTEGER NOT NULL);`)
const memberships=membershipStore(db)
profileAppRegistry(partners,config.accountsOrigin) // startup check only: refuses to start on an invalid key
// Rebuilt per request so an app taken out of the partners file stops being recognised without a restart.
function currentApps(){return profileAppRegistry(currentPartners(),config.accountsOrigin)}
const directory=profileDirectory(db)
const intimate=intimateManager(config.accountsOrigin)
const claimIntimateProof=intimateAccessReplayStore(db)
db.exec(`CREATE TABLE IF NOT EXISTS feed_clients (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS writer_state (did TEXT PRIMARY KEY, repo_rev TEXT, space_rev TEXT, active INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS writer_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, did TEXT NOT NULL, repo_rev TEXT, space_rev TEXT, removed INTEGER NOT NULL, changed_at INTEGER NOT NULL);`)
const issueCount = db.prepare('SELECT COUNT(*) AS n FROM issuances WHERE sub=? AND issued_at>?')
const insertIssue = db.prepare('INSERT INTO issuances (sub, issued_at) VALUES (?, ?)')
const deleteIssue = db.prepare('DELETE FROM issuances WHERE rowid=?')
const usedToken = db.prepare('SELECT 1 FROM used_tokens WHERE jti_hash=?')
const saveToken = db.prepare('INSERT INTO used_tokens (jti_hash,used_at) VALUES (?,?)')
const pendingAdmission = db.prepare('INSERT INTO pending_admissions (sub,did,jti_hash,started_at) VALUES (?,?,?,?)')
const removePending = db.prepare('DELETE FROM pending_admissions WHERE sub=? AND did=? AND jti_hash=?')
const feedClient = db.prepare('SELECT id FROM feed_clients WHERE token_hash=?')
const readWriters = db.prepare('SELECT did,repo_rev,space_rev,active FROM writer_state')
const writeWriter = db.prepare('INSERT OR REPLACE INTO writer_state (did,repo_rev,space_rev,active) VALUES (?,?,?,?)')
const writeEvent = db.prepare('INSERT INTO writer_events (did,repo_rev,space_rev,removed,changed_at) VALUES (?,?,?,?,?)')
const pageEvents = db.prepare('SELECT seq,did,repo_rev AS repoRev,space_rev AS spaceRev,removed,changed_at AS changedAt FROM writer_events WHERE seq>? ORDER BY seq LIMIT ?')
let lastRefresh = 0
let refreshing = null

class ApiError extends Error { constructor(status, message) { super(message); this.status=status } }
async function jsonRequest(url, options={}) {
  let response
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(12000), ...options, redirect:'error' })
  } catch {
    throw new ApiError(502, 'Upstream request failed')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new ApiError(response.status >= 500 ? 502 : response.status, 'Upstream request failed')
  }
  return response.json().catch(() => ({}))
}
const blockedIps=new net.BlockList()
for(const [address,prefix] of [
  ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],
  ['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],
  ['192.0.2.0',24],['192.168.0.0',16],['198.18.0.0',15],
  ['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4],
])blockedIps.addSubnet(address,prefix,'ipv4')
for(const [address,prefix] of [['2001:db8::',32],['2001::',32],['2002::',16]]){
  blockedIps.addSubnet(address,prefix,'ipv6')
}
function publicAddress(address,family){
  if(family===4)return !blockedIps.check(address,'ipv4')
  return family===6 && /^[23]/.test(address) && !blockedIps.check(address,'ipv6')
}
async function safePdsJson(base,path,headers){
  if(config.labWriterPds)return jsonRequest(config.labWriterPds+path,{headers})
  let url
  try{url=new URL(base)}catch{throw new ApiError(502,'Writer PDS endpoint is invalid')}
  if(url.protocol!=='https:'||url.port||url.username||url.password||url.pathname!=='/'||
      url.search||url.hash||!url.hostname.includes('.')||net.isIP(url.hostname)){
    throw new ApiError(502,'Writer PDS endpoint is not a public HTTPS origin')
  }
  const addresses=await dns.lookup(url.hostname,{all:true})
    .catch(()=>{throw new ApiError(502,'Writer PDS DNS resolution failed')})
  if(!addresses.length||addresses.some(x=>!publicAddress(x.address,x.family))){
    throw new ApiError(502,'Writer PDS resolved to a non-public address')
  }
  const chosen=addresses[0]
  return new Promise((resolve,reject)=>{
    const request=https.request(new URL(path,url),{
      method:'GET',headers,timeout:12000,
      // Node 20+ asks for every address (options.all) when it tries IPv4 and IPv6; answer in the shape asked for.
      lookup:(_host,options,callback)=>options?.all?callback(null,[{address:chosen.address,family:chosen.family}]):callback(null,chosen.address,chosen.family),
    },response=>{
      let body=''
      response.on('data',chunk=>{
        body+=chunk
        if(body.length>2_000_000)request.destroy(new Error('Writer PDS response too large'))
      })
      response.on('end',()=>{
        if(response.statusCode!==200)return reject(new ApiError(502,`Writer PDS record check returned HTTP ${response.statusCode}`))
        try{resolve(JSON.parse(body))}catch{reject(new ApiError(502,'Writer PDS returned invalid JSON'))}
      })
    })
    request.on('timeout',()=>request.destroy(new Error('Writer PDS timed out')))
    request.on('error',()=>reject(new ApiError(502,'Writer PDS record check failed')))
    request.end()
  })
}
function atCall(nsid, body, authorization) {
  return jsonRequest(`${config.pds}/xrpc/${nsid}`, {
    method:'POST', headers:{'content-type':'application/json', ...(authorization?{authorization}:{})}, body:JSON.stringify(body),
  })
}
function isAdultAge(age) {
  return Number.isSafeInteger(age) && age>=18
}
async function adultUser(request) {
  const auth = request.headers.authorization || ''
  if (!auth.startsWith('Bearer ') || auth.length > 8192) throw new ApiError(401, 'Sign in to your dating client')
  const jwt = auth.slice(7)
  const id=request.headers['x-odp-client']||defaultAppId
  if(id===null)throw new ApiError(403,'Say which dating client with x-odp-client')
  // Read the file again on every request, so a client taken out of it loses its sign-in powers at once.
  const partners=currentPartners()
  if(typeof id !== 'string' || !Object.hasOwn(partners,id))throw new ApiError(403,'Unknown dating client')
  if(originPolicy(partners,defaultAppId,request.headers['x-odp-client'],request.headers.origin).mismatch)throw new ApiError(403,'This origin may not use that dating client')
  const partner=partners[id]
  if(partner.type==='supabase-adult'){
    const user=await jsonRequest(`${partner.url}/auth/v1/user`,{
      headers:{apikey:partner.publicKey,authorization:`Bearer ${jwt}`},
    })
    if(typeof user?.id!=='string'||!user.id||!user.email_confirmed_at)throw new ApiError(403,'Confirm your email first')
    const url=`${partner.url}/rest/v1/accounts?user_id=eq.${encodeURIComponent(user.id)}&select=age,adult_confirmed_at,consent_at,person_id&limit=1`
    const accounts=await jsonRequest(url,{
      headers:{apikey:partner.serviceKey,authorization:`Bearer ${partner.serviceKey}`},
    })
    const account=Array.isArray(accounts)?accounts[0]:undefined
    if(!isAdultAge(account?.age)||!account.adult_confirmed_at||!account.consent_at||!account.person_id){
      throw new ApiError(403,'Adult account confirmation is required')
    }
    return { appId:id, sub:id==='cherishly'?user.id:`${id}:${user.id}` }
  }
  const result=await jsonRequest(partner.verifyUrl,{
    method:'POST',headers:{authorization:`Bearer ${jwt}`,'x-odp-partner-key':partner.secret},
  })
  if(typeof result?.subject!=='string'||!result.subject||!isAdultAge(result.age)||
      result.emailConfirmed!==true||result.adultConfirmed!==true||result.consent!==true){
    throw new ApiError(403,'Adult account confirmation is required')
  }
  return { appId:id, sub:`${id}:${result.subject}` }
}
async function signingKey(issuer, signal) {
  if (!/^did:plc:[a-z2-7]{24}$/.test(issuer)) throw new ApiError(400, 'Unsupported AT identity')
  const doc = await jsonRequest(`${config.plcUrl}/${issuer}`, signal ? {signal} : undefined)
  if (doc.id !== issuer || !Array.isArray(doc.verificationMethod)) throw new ApiError(400, 'Invalid AT identity')
  const method = doc.verificationMethod.find(x => x.id === `${issuer}#atproto`)
  if (!method?.publicKeyMultibase) throw new ApiError(400, 'AT signing key missing')
  return `did:key:${method.publicKeyMultibase}`
}
async function validateDelegation(token) {
  if (typeof token !== 'string' || token.length > 8192) throw new ApiError(400, 'Invalid delegation token')
  let untrusted
  try { untrusted = parseSpaceToken('delegation', token) } catch { throw new ApiError(400, 'Invalid delegation token') }
  const issuer = untrusted.payload?.iss
  const verified = await verifySpaceToken('delegation', token, {
    getSigningKey: async (iss) => signingKey(iss),
    aud:spaceHostAud(config.authorityDid), sub:config.space,
  }).catch(() => { throw new ApiError(403, 'Delegation token could not be verified') })
  if (verified.payload.iss !== issuer) throw new ApiError(403, 'Delegation identity mismatch')
  return verified.payload
}
async function emptySpaceCheck(did,delegationToken){
  const doc=await jsonRequest(`${config.plcUrl}/${did}`)
  const service=doc.service?.find(item=>item.id===`${did}#atproto_pds`||item.id==='#atproto_pds')
  if(doc.id!==did||service?.type!=='AtprotoPersonalDataServer'||
      typeof service.serviceEndpoint!=='string'){
    throw new ApiError(502,'AT identity has no usable PDS endpoint')
  }
  const keypair=await P256Keypair.create()
  const grant=await atCall('com.atproto.space.authorizeSpaceSync',{
    space:config.space,credentialKey:keypair.did(),delegationToken,
  })
  return async()=>{
    const sig=await createSpaceSigHeaders({
      authorization:`Atproto-Space-Credential ${grant.credential}`,
      audience:did,keypair,
    })
    const query=new URLSearchParams({space:config.space,repo:did,limit:'1',excludeValues:'true'})
    const page=await safePdsJson(service.serviceEndpoint,
      `/xrpc/com.atproto.space.listRecords?${query}`,sig.headers)
    if(!Array.isArray(page.records))throw new ApiError(502,'Writer PDS returned an invalid record list')
    if(page.records.length)throw new ApiError(409,'Delete all dating Space records before withdrawing')
  }
}
async function authoritySession() {
  return atCall('com.atproto.server.createSession', {
    identifier:config.authorityHandle, password:config.authorityPassword,
  })
}
async function invite(sub) {
  const now = Date.now()
  // Reserve the place before any await: parallel requests from one account must not all pass the check.
  db.exec('BEGIN IMMEDIATE')
  let reserved
  try {
    if (issueCount.get(sub, now-86400000).n >= 5) throw new ApiError(429, 'Too many account invitations today')
    reserved = insertIssue.run(sub, now).lastInsertRowid
    db.exec('COMMIT')
  } catch (error) { db.exec('ROLLBACK'); throw error }
  const admin = Buffer.from(`admin:${config.adminPassword}`).toString('base64')
  let result
  try { result = await atCall('com.atproto.server.createInviteCode', {useCount:1}, `Basic ${admin}`) }
  catch (error) { deleteIssue.run(reserved); throw error }
  return {inviteCode:result.code, pdsUrl:config.publicPds}
}
async function admit(sub, token) {
  const proof = await validateDelegation(token)
  const did = proof.iss
  const jtiHash = createHash('sha256').update(proof.jti).digest('hex')
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare('DELETE FROM pending_admissions WHERE started_at<?').run(Date.now()-300000)
    const existing = memberships.getGrant(sub)
    if (existing && existing.did !== did) throw new ApiError(409, 'This account is linked to another AT identity')
    const member = memberships.getMember(did)
    if(member?.status==='suspended')throw new ApiError(403,'This AT identity is suspended from the Space')
    if (usedToken.get(jtiHash)) throw new ApiError(409, 'Delegation token has already been used')
    try { pendingAdmission.run(sub,did,jtiHash,Date.now()) }
    catch { throw new ApiError(409, 'Admission is already in progress') }
    db.exec('COMMIT')
  } catch (error) { db.exec('ROLLBACK'); throw error }
  try {
    const session = await authoritySession()
    await atCall('com.atproto.memberspace.putMembers', {space:config.space,members:[{
      $type:'com.atproto.memberspace.defs#member',did,read:true,write:true,
    }]}, `Bearer ${session.accessJwt}`)
    db.exec('BEGIN IMMEDIATE')
    try {
      memberships.admit(sub,did,Date.now())
      saveToken.run(jtiHash,Date.now())
      removePending.run(sub,did,jtiHash)
      db.exec('COMMIT')
    } catch(error) { db.exec('ROLLBACK'); throw error }
  } catch(error) {
    removePending.run(sub,did,jtiHash)
    throw error
  }
  return {did,spaceUri:config.space}
}
async function withdraw(token) {
  const proof=await validateDelegation(token)
  const did=proof.iss
  const admission=memberships.getMember(did)
  if(!admission||admission.status!=='active')throw new ApiError(409,'This AT identity is not an active member')
  const jtiHash=createHash('sha256').update(proof.jti).digest('hex')
  db.exec('BEGIN IMMEDIATE')
  try {
    if(usedToken.get(jtiHash))throw new ApiError(409,'Delegation token has already been used')
    try { pendingAdmission.run(`@withdraw:${did}`,did,jtiHash,Date.now()) }
    catch { throw new ApiError(409,'Membership change is already in progress') }
    db.exec('COMMIT')
  }catch(error){db.exec('ROLLBACK');throw error}
  let removed=false
  try {
    const checkEmpty=await emptySpaceCheck(did,token)
    await checkEmpty()
    const session=await authoritySession()
    await atCall('com.atproto.memberspace.removeMembers',{space:config.space,dids:[did]},
      `Bearer ${session.accessJwt}`)
    removed=true
    await checkEmpty()
    db.exec('BEGIN IMMEDIATE')
    try {
      memberships.withdraw(did)
      directory.update(did,[])
      saveToken.run(jtiHash,Date.now())
      removePending.run(`@withdraw:${did}`,did,jtiHash)
      db.exec('COMMIT')
    }catch(error){db.exec('ROLLBACK');throw error}
  }catch(error){
    if(removed){
      try{
        const session=await authoritySession()
        await atCall('com.atproto.memberspace.putMembers',{space:config.space,members:[{
          $type:'com.atproto.memberspace.defs#member',did,read:true,write:true,
        }]},`Bearer ${session.accessJwt}`)
      }catch(restoreError){console.error('Membership restoration after failed withdrawal also failed',restoreError)}
    }
    removePending.run(`@withdraw:${did}`,did,jtiHash)
    throw error
  }
  return {did,spaceUri:config.space,withdrawn:true}
}
function authenticateFeed(request) {
  const auth=request.headers.authorization||''
  if(!auth.startsWith('Bearer ')||auth.length>1024)throw new ApiError(401,'Client token required')
  const token=auth.slice(7)
  const hash=createHash('sha256').update(token).digest('hex')
  const client=feedClient.get(hash)
  if(!client)throw new ApiError(403,'Client token rejected')
  const policy=feedTokenPolicy(currentPartners(),client.id,request.headers['x-odp-client'])
  if(!policy.allowed)throw new ApiError(403,policy.message)
  return client.id
}
async function updateProfileDirectory(sub,appId,input) {
  const { mode, appIds }=resolveProfileSharing(input,currentApps(),appId)
  const proof=await validateDelegation(input.delegationToken)
  const did=proof.iss
  const spaceUri=ownerProfileSpace(did)
  const hash=createHash('sha256').update(proof.jti).digest('hex')
  db.exec('BEGIN IMMEDIATE')
  try {
    if(memberships.getGrant(sub)?.did!==did||memberships.getMember(did)?.status!=='active')
      throw new ApiError(403,'This account has no active grant for that AT identity')
    if(usedToken.get(hash))throw new ApiError(409,'Delegation token has already been used')
    directory.update(did,appIds)
    saveToken.run(hash,Date.now())
    db.exec('COMMIT')
  }catch(error){db.exec('ROLLBACK');throw error}
  return {did,spaceUri,mode,appIds}
}
function profileDirectoryPage(request) {
  const clientId=authenticateFeed(request)
  if(!currentApps().has(clientId))throw new ApiError(403,'Client is not registered for profile discovery')
  const url=new URL(request.url,'http://127.0.0.1')
  const after=Number(url.searchParams.get('after')||'0')
  const limit=Number(url.searchParams.get('limit')||'100')
  if(!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(limit)||limit<1||limit>100)
    throw new ApiError(400,'Invalid profile directory cursor or limit')
  const events=directory.page(clientId,after,limit)
  return {clientId,events,cursor:events.at(-1)?.seq||after}
}
async function intimateRpc(name,params) {
  const adapter=currentPartners().cherishly
  if(adapter?.type!=='supabase-adult')
    throw new ApiError(503,'Private profile sharing is unavailable')
  return jsonRequest(`${adapter.url}/rest/v1/rpc/${name}`,{
    method:'POST',signal:AbortSignal.timeout(4500),
    headers:{apikey:adapter.serviceKey,authorization:`Bearer ${adapter.serviceKey}`,'content-type':'application/json'},
    body:JSON.stringify(params),
  })
}
function intimateParameters(ownerDid,readerDid,appId) {
  return {p_owner_did:ownerDid,p_reader_did:readerDid,p_app_id:appId}
}
async function managedIntimateAccess(req,url) {
  const apps=currentApps()
  return checkIntimateAccess({
    url,auth:req.headers.authorization,manager:intimate,
    signingKey:did=>signingKey(did,AbortSignal.timeout(3500)),
    claim:claimIntimateProof,
    appIdForClient:clientId=>apps.list().find(app=>app.clientId===clientId)?.id,
    checkRead:({ownerDid,readerDid,appId,spaceUri})=>intimateRpc('authorize_intimate_space_read',{
      ...intimateParameters(ownerDid,readerDid,appId),p_space_uri:spaceUri,p_record_cid:null,
    }),
  })
}
async function discoverIntimateSpace(req,input) {
  const appId=authenticateFeed(req)
  if(!currentApps().has(appId))throw new ApiError(403,'Client is not registered for profile discovery')
  const ownerDid=input?.ownerDid
  if(typeof ownerDid!=='string'||!/^did:plc:[a-z2-7]{24}$/.test(ownerDid))
    throw new ApiError(400,'An AT profile identity is required')
  const memberKey=input?.memberKey
  if(memberKey!==undefined&&(typeof memberKey!=='string'||!memberKey.trim()||Buffer.byteLength(memberKey)>80))
    throw new ApiError(400,'Invalid profile member key')
  const proof=await validateDelegation(input.delegationToken)
  if(!claimIntimateProof(proof))throw new ApiError(409,'Delegation token has already been used')
  const denied={spaceUri:null}
  const spaceUri=await intimateRpc('find_intimate_space_for_reader',{
    ...intimateParameters(ownerDid,proof.iss,appId),p_member_key:memberKey??null,
  })
  const sourceOwner=intimateSpaceOwner(spaceUri)
  return sourceOwner&&sourceOwner!==proof.iss&&(memberKey!==undefined||sourceOwner===ownerDid) ? {spaceUri} : denied
}
async function refreshWriters() {
  if(refreshing)return refreshing
  refreshing=(async()=>{
    const session=await authoritySession()
    const params=new URLSearchParams({space:config.space})
    const delegation=await jsonRequest(`${config.pds}/xrpc/com.atproto.space.getDelegationToken?${params}`,{
      headers:{authorization:`Bearer ${session.accessJwt}`},
    })
    const keypair=await P256Keypair.create()
    const grant=await atCall('com.atproto.space.authorizeSpaceSync',{
      space:config.space,credentialKey:keypair.did(),delegationToken:delegation.token,
    })
    const known=new Map(readWriters.all().map(x=>[x.did,x]))
    const seen=new Set()
    let cursor
    do {
      const q=new URLSearchParams({space:config.space,limit:'100'})
      if(cursor)q.set('cursor',cursor)
      const sig=await createSpaceSigHeaders({authorization:`Atproto-Space-Credential ${grant.credential}`,
        audience:config.authorityDid,keypair})
      const page=await jsonRequest(`${config.pds}/xrpc/com.atproto.space.listWriters?${q}`,{headers:sig.headers})
      for(const item of page.repos||[]){
        if(!item.repo?.startsWith('did:'))continue
        seen.add(item.repo)
        const prior=known.get(item.repo)
        if(!prior||!prior.active||prior.repo_rev!==item.repoRev||prior.space_rev!==item.spaceRev){
          writeWriter.run(item.repo,item.repoRev||null,item.spaceRev||null,1)
          writeEvent.run(item.repo,item.repoRev||null,item.spaceRev||null,0,Date.now())
        }
      }
      cursor=page.cursor
    }while(cursor)
    for(const [did,prior] of known){if(prior.active&&!seen.has(did)){
      writeWriter.run(did,prior.repo_rev,prior.space_rev,0)
      writeEvent.run(did,prior.repo_rev,prior.space_rev,1,Date.now())
    }}
    lastRefresh=Date.now()
  })().finally(()=>{refreshing=null})
  return refreshing
}
async function changes(request) {
  const clientId=authenticateFeed(request)
  const url=new URL(request.url,'http://127.0.0.1')
  const after=Number(url.searchParams.get('after')||'0')
  const limit=Number(url.searchParams.get('limit')||'100')
  if(!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(limit)||limit<1||limit>100)throw new ApiError(400,'Invalid feed cursor or limit')
  if(Date.now()-lastRefresh>300000)await refreshWriters()
  const events=pageEvents.all(after,limit).map(x=>({...x,removed:!!x.removed}))
  return {spaceUri:config.space,clientId,events,cursor:events.at(-1)?.seq||after,refreshedAt:lastRefresh}
}
async function partnerCredential(request, key) {
  authenticateFeed(request)
  if(typeof key!=='string'||!isP256DidKey(key))throw new ApiError(400,'A P-256 credential key is required')
  const session=await authoritySession()
  const q=new URLSearchParams({space:config.space})
  const delegation=await jsonRequest(`${config.pds}/xrpc/com.atproto.space.getDelegationToken?${q}`,{
    headers:{authorization:`Bearer ${session.accessJwt}`},
  })
  const grant=await atCall('com.atproto.space.authorizeSpaceSync',{
    space:config.space,credentialKey:key,delegationToken:delegation.token,
  })
  return {credential:grant.credential,spaceUri:config.space,authorityDid:config.authorityDid,expiresInSeconds:600}
}
function respond(res,status,obj,origin) {
  const body=JSON.stringify(obj)
  res.writeHead(status, {'content-type':'application/json','content-length':Buffer.byteLength(body),
    'cache-control':'no-store','vary':'Origin',...(origin?{'access-control-allow-origin':origin}:{})})
  res.end(body)
}
const server=http.createServer(async(req,res)=>{
  let origin
  try {
    // The partners file is read per request; an unreadable file answers 503 instead of crashing.
    origin=originPolicy(currentPartners(),defaultAppId,req.headers['x-odp-client'],req.headers.origin).allowOrigin
    if(req.method==='OPTIONS'){
      res.writeHead(origin?204:403,{'access-control-allow-origin':origin||'null','access-control-allow-methods':'GET, POST, OPTIONS','access-control-allow-headers':'authorization,content-type,x-odp-client','access-control-max-age':'300','vary':'Origin'});res.end();return
    }
    if(req.url==='/logo.svg'&&req.method==='GET'){
      const svg='<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" rx="28" fill="#24384b"/><text x="64" y="79" text-anchor="middle" fill="#ffffff" font-family="Arial,sans-serif" font-size="40" font-weight="700">ODP</text></svg>'
      res.writeHead(200,{'content-type':'image/svg+xml','content-length':Buffer.byteLength(svg),'cache-control':'public,max-age=86400'});res.end(svg);return
    }
    if(req.url==='/health'&&req.method==='GET'){
      db.prepare('SELECT 1').get()
      await jsonRequest(`${config.pds}/xrpc/_health`)
      return respond(res,200,{ok:true},origin)
    }
    if(req.url==='/v1/config'&&req.method==='GET') return respond(res,200,{
      pdsUrl:config.publicPds,spaceUri:config.space,homeAppId:defaultAppId,intimateManagingApp:intimate.ref,
    },origin)
    if(req.url?.startsWith('/v1/space/changes')&&req.method==='GET') return respond(res,200,await changes(req),origin)
    if(req.method==='GET'){
      const url=new URL(req.url,'http://127.0.0.1')
      const path=url.pathname
      if(path==='/.well-known/did.json')return respond(res,200,intimate.document,origin)
      if(path===`/xrpc/${intimateAccessMethod}`)return respond(res,200,await managedIntimateAccess(req,url),origin)
      if(path==='/v1/apps')return respond(res,200,{apps:currentApps().list()},origin)
      const metadata=/^\/v1\/apps\/([a-z][a-z0-9-]{1,40})\/client-metadata\.json$/.exec(path)
      if(metadata)return respond(res,200,currentApps().metadata(metadata[1]),origin)
      if(path==='/v1/profile-directory')return respond(res,200,profileDirectoryPage(req),origin)
    }
    if(req.method!=='POST'||!['/v1/invites','/v1/admit','/v1/withdraw','/v1/space/credential','/v1/profile-directory','/v1/intimate-space'].includes(req.url)) throw new ApiError(404,'Not found')
    let body=''
    for await(const chunk of req){body+=chunk;if(body.length>16384)throw new ApiError(413,'Request too large')}
    const input=body?JSON.parse(body):{}
    if(input===null||typeof input!=='object'||Array.isArray(input))throw new ApiError(400,'The request body must be a JSON object')
    if(req.url==='/v1/space/credential')return respond(res,200,await partnerCredential(req,input.credentialKey),origin)
    if(req.url==='/v1/withdraw')return respond(res,200,await withdraw(input.delegationToken),origin)
    if(req.url==='/v1/intimate-space')return respond(res,200,await discoverIntimateSpace(req,input),origin)
    const {sub,appId}=await adultUser(req)
    if(req.url==='/v1/profile-directory')return respond(res,200,await updateProfileDirectory(sub,appId,input),origin)
    const output=req.url==='/v1/invites'?await invite(sub):await admit(sub,input.delegationToken)
    respond(res,200,output,origin)
  }catch(error){
    const status=error instanceof ApiError||error instanceof ProfileDirectoryError||error instanceof IntimateAccessError
      ? error.status : error instanceof SyntaxError ? 400 : 500
    if(status===500)console.error('admission request failed',error)
    respond(res,status,{error:status===500?'Internal error':error.message},origin)
  }
})
server.listen(config.port,'127.0.0.1',()=>console.log(`ODP authority service listening on loopback ${config.port}`))
async function scheduledSync(){
  try { await refreshWriters(); await notifyWebhooks(currentAppSettings().webhooks) }
  catch(error){console.error('Scheduled Space sync failed',error.message)}
}
setInterval(scheduledSync,300000).unref()
setTimeout(scheduledSync,15000).unref()
