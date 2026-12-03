// Drives the fictional-example loader against a fake PDS that enforces the
// constraints the real Spaces PDS enforces: a did:web account needs a service
// JWT its own published document can verify, activation re-resolves that
// document, a record may not reference an unknown blob, a member bearer token
// may not read another member's repo, and a Space credential read of a record
// must request the MAC the host answers it with.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import {createHash, randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {P256Keypair, Secp256k1Keypair, verifySignature} from '@atproto/crypto'
import {RECORD_MAC_PROFILE, decapsulate, parseMacRequest} from '@atproto/space'
import * as examples from './examples.mjs'

const HOST='pds.example.org'
const AUTHORITY='did:plc:zzzzzzzzzzzzzzzzzzzzzzzz'
const AUTHORITY_HANDLE=`authority.${HOST}`
const AUTHORITY_PASSWORD='authority-password-that-is-long-enough'
const ADMIN='admin-password-that-is-long-enough'
const SPACE=`at:space/${AUTHORITY}/com.opendatingprotocol.datingSpace/main`
// One unrelated real member of the same Space. Nothing here may touch it.
const REAL_MEMBER='did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const REAL_RECORD=`${REAL_MEMBER}|${examples.PROFILE}|self`

const BASE32='abcdefghijklmnopqrstuvwxyz234567'
function base32(bytes){
  let bits=0
  let value=0
  let out=''
  for(const byte of bytes){
    value=(value<<8)|byte
    bits+=8
    while(bits>=5){out+=BASE32[(value>>>(bits-5))&31];bits-=5}
  }
  if(bits)out+=BASE32[(value<<(5-bits))&31]
  return out
}
function blobCid(bytes){
  return 'b'+base32(Buffer.concat([Buffer.from([1,0x55,0x12,0x20]),createHash('sha256').update(bytes).digest()]))
}

function fakePds(dir){
  const state={
    accounts:new Map(),sessions:new Map(),records:new Map(),blobs:new Map(),
    members:new Map([[REAL_MEMBER,{read:true,write:true}]]),
    invites:new Set(),calls:[],macShares:[],deleteAccountSupported:true,
  }
  state.records.set(REAL_RECORD,{$type:examples.PROFILE,kind:'single',displayName:'A real person'})
  const docOf=handle=>{
    const file=path.join(dir,'data','examples','did',handle,'did.json')
    return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null
  }
  const keyIn=(doc,name)=>{
    const method=doc?.verificationMethod?.find(entry=>entry.id===`${doc.id}#${name}`)
    return method?`did:key:${method.publicKeyMultibase}`:null
  }
  const owner=request=>{
    const auth=request.headers.authorization||''
    return auth.startsWith('Bearer ')?state.sessions.get(auth.slice(7))??null:null
  }
  const isAdmin=request=>request.headers.authorization===
    `Basic ${Buffer.from(`admin:${ADMIN}`).toString('base64')}`
  // The PDS lets a member read its own repo with a bearer token, and any
  // member repo only with a Space credential. Never another member by bearer.
  // A credential read of a single record also has to ask for the MAC the host
  // answers that record with: the live PDS refused a getRecord that did not.
  // Only `getRecord` has a MAC profile, so the other reads take the request
  // without needing it, and the host derives the MAC key from the requested key
  // share with the repo's own key agreement key.
  // Returns the refusal a read earns, or null when it is allowed.
  const readDenial=(request,repo,macRequired=false)=>{
    const auth=request.headers.authorization||''
    if(!auth.startsWith('Atproto-Space-Credential '))
      return owner(request)===repo?null:[403,{error:'Forbidden'}]
    if(request.headers['atproto-space-audience']!==repo||
       !request.headers.signature||!request.headers['signature-input'])
      return [403,{error:'Forbidden'}]
    let requested
    try{requested=parseMacRequest(request.headers['accept-signature'],RECORD_MAC_PROFILE)}
    catch(error){return [400,{error:'InvalidSpaceMac',message:error.message}]}
    if(!requested)
      return macRequired
        ? [400,{error:'InvalidSpaceMac',
          message:`A MAC must be requested with tag "${RECORD_MAC_PROFILE}"`}]
        : null
    const account=state.accounts.get(repo)
    if(!account)return [403,{error:'Forbidden'}]
    try{decapsulate(account.kem,requested.keyShare)}
    catch(error){return [400,{error:'InvalidSpaceMac',message:error.message}]}
    state.macShares.push({repo,keyShare:requested.keyShare})
    return null
  }

  async function handle(nsid,query,body,request){
    state.calls.push({nsid,did:body?.did||body?.repo||query.get('repo')||null})
    if(/plc|signPlcOperation|submitPlcOperation|requestPlcOperationSignature/i.test(nsid))
      throw Object.assign(new Error('a public PLC write was attempted'),{status:500})
    switch(nsid){
      case 'com.atproto.server.createInviteCode':{
        if(!isAdmin(request))return [401,{error:'AuthenticationRequired'}]
        const code=`invite-${randomUUID()}`
        state.invites.add(code)
        return [200,{code}]
      }
      case 'com.atproto.server.createAccount':{
        const auth=request.headers.authorization||''
        if(!auth.startsWith('Bearer '))return [401,{error:'AuthenticationRequired'}]
        const [header,payload,signature]=auth.slice(7).split('.')
        const claims=JSON.parse(Buffer.from(payload,'base64url').toString())
        if(JSON.parse(Buffer.from(header,'base64url').toString()).alg!=='ES256K')
          return [400,{error:'InvalidRequest',message:'unexpected JWT algorithm'}]
        if(claims.iss!==body.did||claims.aud!==`did:web:${HOST}`||
           claims.lxm!=='com.atproto.server.createAccount'||claims.exp<Math.floor(Date.now()/1000))
          return [400,{error:'InvalidRequest',message:'bad service auth claims'}]
        const doc=docOf(body.handle)
        const key=keyIn(doc,'atproto')
        if(!doc||doc.id!==body.did||!key)
          return [400,{error:'InvalidRequest',message:'did:web document does not resolve'}]
        const verified=await verifySignature(key,Buffer.from(`${header}.${payload}`,'utf8'),
          Buffer.from(signature,'base64url'))
        if(!verified)return [401,{error:'AuthenticationRequired',message:'bad service auth signature'}]
        if(!state.invites.delete(body.inviteCode))return [400,{error:'InvalidInviteCode'}]
        if(!body.handle.endsWith(`.${HOST}`))return [400,{error:'InvalidHandle'}]
        for(const account of state.accounts.values()){
          if(account.handle===body.handle||account.did===body.did||account.email===body.email)
            return [400,{error:'HandleNotAvailable'}]
        }
        const account={did:body.did,handle:body.handle,email:body.email,password:body.password,
          activated:false,
          signing:await Secp256k1Keypair.create(),kem:await P256Keypair.create()}
        state.accounts.set(body.did,account)
        addActor(dir,account.did,account.handle)
        const token=randomUUID()
        state.sessions.set(token,body.did)
        return [200,{did:body.did,handle:body.handle,accessJwt:token,refreshJwt:randomUUID()}]
      }
      case 'com.atproto.server.createSession':{
        if(body.identifier===AUTHORITY_HANDLE&&body.password===AUTHORITY_PASSWORD){
          const token=randomUUID()
          state.sessions.set(token,AUTHORITY)
          return [200,{did:AUTHORITY,handle:AUTHORITY_HANDLE,accessJwt:token}]
        }
        const account=[...state.accounts.values()].find(entry=>entry.handle===body.identifier)
        if(!account||account.password!==body.password)return [401,{error:'AuthenticationRequired'}]
        const token=randomUUID()
        state.sessions.set(token,account.did)
        return [200,{did:account.did,handle:account.handle,accessJwt:token}]
      }
      case 'com.atproto.server.checkAccountStatus':{
        const did=owner(request)
        const account=state.accounts.get(did)
        if(!account)return [401,{error:'AuthenticationRequired'}]
        return [200,{activated:account.activated,validDid:validDoc(account)}]
      }
      case 'com.atproto.identity.getRecommendedDidCredentials':{
        const account=state.accounts.get(owner(request))
        if(!account)return [401,{error:'AuthenticationRequired'}]
        return [200,{alsoKnownAs:[`at://${account.handle}`],rotationKeys:[],
          verificationMethods:{atproto:account.signing.did(),atproto_kem:account.kem.did()},
          services:{atproto_pds:{type:'AtprotoPersonalDataServer',endpoint:`https://${HOST}`}}}]
      }
      case 'com.atproto.server.activateAccount':{
        const account=state.accounts.get(owner(request))
        if(!account)return [401,{error:'AuthenticationRequired'}]
        if(!validDoc(account))
          return [400,{error:'InvalidRequest',message:'the published did:web document is not current'}]
        account.activated=true
        return [200,{}]
      }
      case 'com.atproto.server.deactivateAccount':{
        const account=state.accounts.get(owner(request))
        if(!account)return [401,{error:'AuthenticationRequired'}]
        account.activated=false
        return [200,{}]
      }
      case 'com.atproto.admin.deleteAccount':{
        if(!isAdmin(request))return [401,{error:'AuthenticationRequired'}]
        if(!state.deleteAccountSupported)return [501,{error:'MethodNotImplemented'}]
        if(!state.accounts.delete(body.did))return [404,{error:'AccountNotFound'}]
        removeActor(dir,body.did)
        for(const key of [...state.records.keys()])if(key.startsWith(`${body.did}|`))state.records.delete(key)
        return [200,{}]
      }
      case 'com.atproto.memberspace.listMembers':{
        if(owner(request)!==AUTHORITY)return [403,{error:'Forbidden'}]
        if(query.get('space')!==SPACE)return [404,{error:'SpaceNotFound'}]
        const all=[...state.members].map(([did,rights])=>({did,...rights}))
        const start=Number(query.get('cursor')||'0')
        const page=all.slice(start,start+3)
        const next=start+3
        return [200,{members:page,...(next<all.length?{cursor:String(next)}:{})}]
      }
      case 'com.atproto.memberspace.putMembers':{
        if(owner(request)!==AUTHORITY)return [403,{error:'Forbidden'}]
        for(const member of body.members)state.members.set(member.did,{read:member.read,write:member.write})
        return [200,{}]
      }
      case 'com.atproto.memberspace.removeMembers':{
        if(owner(request)!==AUTHORITY)return [403,{error:'Forbidden'}]
        for(const did of body.dids)state.members.delete(did)
        return [200,{}]
      }
      case 'com.atproto.space.getDelegationToken':{
        if(!owner(request))return [401,{error:'AuthenticationRequired'}]
        return [200,{token:`delegation-${randomUUID()}`}]
      }
      case 'com.atproto.space.authorizeSpaceSync':
        return [200,{credential:`credential-${randomUUID()}`}]
      case 'com.atproto.repo.uploadBlob':{
        if(!state.accounts.has(owner(request)))return [401,{error:'AuthenticationRequired'}]
        const cid=blobCid(body)
        state.blobs.set(cid,{bytes:body,mime:request.headers['content-type']})
        return [200,{blob:{$type:'blob',ref:{$link:cid},mimeType:request.headers['content-type'],size:body.length}}]
      }
      case 'com.atproto.space.putRecord':{
        if(body.space!==SPACE)return [404,{error:'SpaceNotFound'}]
        if(owner(request)!==body.repo)return [403,{error:'Forbidden'}]
        if(!state.members.has(body.repo))return [403,{error:'Forbidden',message:'not a member'}]
        for(const cid of blobRefs(body.record)){
          if(!state.blobs.has(cid))return [400,{error:'InvalidRequest',message:`unknown blob ${cid}`}]
        }
        state.records.set(`${body.repo}|${body.collection}|${body.rkey}`,body.record)
        return [200,{}]
      }
      case 'com.atproto.space.getRecord':{
        const repo=query.get('repo')
        if(query.get('space')!==SPACE)return [404,{error:'SpaceNotFound'}]
        const denied=readDenial(request,repo,true)
        if(denied)return denied
        const value=state.records.get(`${repo}|${query.get('collection')}|${query.get('rkey')}`)
        return value?[200,{value}]:[404,{error:'RecordNotFound'}]
      }
      case 'com.atproto.space.listRecords':{
        const repo=query.get('repo')
        const denied=readDenial(request,repo)
        if(denied)return denied
        const records=[...state.records]
          .filter(([key])=>key.startsWith(`${repo}|${query.get('collection')}|`))
          .map(([key,value])=>({collection:query.get('collection'),rkey:key.split('|')[2],value}))
        return [200,{records}]
      }
      case 'com.atproto.space.deleteRecord':{
        if(owner(request)!==body.repo)return [403,{error:'Forbidden'}]
        const key=`${body.repo}|${body.collection}|${body.rkey}`
        if(!state.records.delete(key))return [404,{error:'RecordNotFound'}]
        return [200,{}]
      }
      case 'com.atproto.space.getBlob':{
        const denied=readDenial(request,query.get('repo'))
        if(denied)return denied
        const blob=state.blobs.get(query.get('cid'))
        return blob?[200,blob.bytes,blob.mime]:[404,{error:'BlobNotFound'}]
      }
      default:
        return [404,{error:'MethodNotImplemented'}]
    }
  }
  function validDoc(account){
    const doc=docOf(account.handle)
    return Boolean(doc)&&doc.id===account.did&&
      keyIn(doc,'atproto')===account.signing.did()&&
      keyIn(doc,'atproto_kem')===account.kem.did()&&
      doc.alsoKnownAs?.[0]===`at://${account.handle}`&&
      doc.service?.[0]?.serviceEndpoint===`https://${HOST}`
  }
  const server=http.createServer((request,response)=>{
    const url=new URL(request.url,'http://127.0.0.1')
    const nsid=url.pathname.replace('/xrpc/','')
    const chunks=[]
    request.on('data',chunk=>chunks.push(chunk))
    request.on('end',async()=>{
      const raw=Buffer.concat(chunks)
      const json=request.headers['content-type']==='application/json'&&raw.length
      let result
      try{
        result=await handle(nsid,url.searchParams,json?JSON.parse(raw.toString()):raw,request)
      }catch(error){result=[500,{error:'InternalError',message:error.message}]}
      const [status,payload,mime]=result
      if(Buffer.isBuffer(payload)){
        response.writeHead(status,{'content-type':mime})
        response.end(payload)
        return
      }
      const text=JSON.stringify(payload)
      response.writeHead(status,{'content-type':'application/json'})
      response.end(text)
    })
  })
  return {state,server,docOf}
}

function blobRefs(record){
  const found=[]
  const walk=value=>{
    if(Array.isArray(value))value.forEach(walk)
    else if(value&&typeof value==='object'){
      if(value.$type==='blob'&&value.ref?.$link)found.push(value.ref.$link)
      else Object.values(value).forEach(walk)
    }
  }
  walk(record)
  return found
}

function accountDbPath(dir){return path.join(dir,'data','pds','account.sqlite')}
function withActorDb(dir,run){
  const db=new DatabaseSync(accountDbPath(dir))
  try{return run(db)}finally{db.close()}
}
function addActor(dir,did,handle){
  withActorDb(dir,db=>db.prepare('INSERT INTO actor (did,handle) VALUES (?,?)').run(did,handle))
}
function removeActor(dir,did){
  withActorDb(dir,db=>db.prepare('DELETE FROM actor WHERE did=?').run(did))
}

const repoFixtures=fileURLToPath(new URL('../../fixtures/',import.meta.url))
// Windows keeps no POSIX permission bits, so only Linux can check them.
const posix=process.platform!=='win32'

function openHome(dir){
  return examples.loadHome({configDir:path.join(dir,'config'),dataDir:path.join(dir,'data'),
    fixtureDir:path.join(dir,'fixtures')})
}

/** A throwaway ODP home: root-only configuration, PDS account table, fake PDS. */
async function makeHome(t){
  const dir=fs.mkdtempSync(path.join(process.env.RUNNER_TEMP||process.env.TMPDIR||'/tmp','odp-examples-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  fs.mkdirSync(path.join(dir,'config'),{recursive:true})
  fs.mkdirSync(path.join(dir,'data','pds'),{recursive:true})
  withActorDb(dir,db=>db.exec('CREATE TABLE actor (did TEXT PRIMARY KEY, handle TEXT)'))
  const pds=fakePds(dir)
  await new Promise(resolve=>pds.server.listen(0,'127.0.0.1',resolve))
  t.after(()=>pds.server.close())
  const port=pds.server.address().port
  fs.writeFileSync(path.join(dir,'config','pds.env'),
    `PDS_HOSTNAME=${HOST}\nPDS_ADMIN_PASSWORD=${ADMIN}\n`)
  fs.writeFileSync(path.join(dir,'config','authority.env'),
    `ODP_SPACE_AUTHORITY_PASSWORD=${AUTHORITY_PASSWORD}\n`)
  fs.writeFileSync(path.join(dir,'config','admission.env'),
    `ODP_PDS_URL=http://127.0.0.1:${port}\n`)
  fs.writeFileSync(path.join(dir,'config','space.json'),JSON.stringify({
    spaceUri:SPACE,authorityDid:AUTHORITY,authorityHandle:AUTHORITY_HANDLE}))
  fs.mkdirSync(path.join(dir,'fixtures'),{recursive:true})
  for(const name of ['demo-profiles.json','demo-clip.mp4'])
    fs.copyFileSync(path.join(repoFixtures,name),path.join(dir,'fixtures',name))
  const home=openHome(dir)
  home.docRetry={attempts:1,wait:0}
  // Stand in for this home's own HTTPS proxy, which serves the prepared documents.
  home.publicFetch=async url=>{
    const handle=new URL(url).hostname
    if(new URL(url).pathname!=='/.well-known/did.json')return new Response('',{status:404})
    const doc=pds.docOf(handle)
    return doc
      ? new Response(JSON.stringify(doc),{status:200,headers:{'content-type':'application/did+ld+json'}})
      : new Response('',{status:404})
  }
  return {dir,home,pds}
}

const demoDids=()=>examples.EXAMPLE_IDS.map(id=>examples.exampleDid(id,HOST))

test('one load creates ten did:web examples, admits them and reads every record back', async t=>{
  const {home,pds,dir}=await makeHome(t)
  const result=await examples.load(home)

  assert.equal(result.created.length,10)
  assert.equal(result.admitted.length,10)
  assert.equal(result.written,20,'ten profiles and ten listings')
  assert.equal(result.blobs,29,'twenty-eight PNGs and one MP4 read back through a Space credential')
  assert.deepEqual(result.handles,examples.EXAMPLE_IDS.map(id=>`demo-${id}.${HOST}`))

  // Exactly the ten, plus the unrelated real member that was already there.
  assert.deepEqual([...pds.state.members.keys()].sort(),[REAL_MEMBER,...demoDids()].sort())
  assert.deepEqual(pds.state.records.get(REAL_RECORD),
    {$type:examples.PROFILE,kind:'single',displayName:'A real person'})
  assert.equal([...pds.state.accounts.keys()].length,10)
  for(const account of pds.state.accounts.values())assert.equal(account.activated,true)

  // No public PLC write of any kind was attempted.
  assert.equal(pds.state.calls.some(call=>/plc/i.test(call.nsid)),false)
  const touched=new Set(pds.state.calls.map(call=>call.did).filter(Boolean))
  assert.deepEqual([...touched].filter(did=>!demoDids().includes(did)),[],
    'no call named a DID outside the ten examples')

  // Every example is visibly fictional in the Space.
  for(const id of examples.EXAMPLE_IDS){
    const did=examples.exampleDid(id,HOST)
    const profile=pds.state.records.get(`${did}|${examples.PROFILE}|self`)
    assert.equal(profile.example,true)
    assert.match(profile.displayName,/^Example: /)
    const listing=pds.state.records.get(`${did}|${examples.LISTING}|${examples.listingKey(id)}`)
    assert.equal(listing.example,true)
    assert.equal(listing.createdBy,examples.PROVENANCE)
    assert.equal(listing.profile,`${SPACE}/${did}/${examples.PROFILE}/self`)
  }

  // The state file keeps keys and passwords root-only and holds no session token.
  const statePath=path.join(dir,'data','examples','state.json')
  if(posix)assert.equal(fs.statSync(statePath).mode&0o777,0o600)
  const saved=JSON.parse(fs.readFileSync(statePath,'utf8'))
  assert.equal(saved.accounts.length,10)
  assert.equal(saved.accounts.some(item=>'accessJwt' in item),false)

  // The published documents stay world-readable, since they are public by design.
  const doc=path.join(dir,'data','examples','did',`demo-01.${HOST}`,'did.json')
  if(posix)assert.equal(fs.statSync(doc).mode&0o777,0o644)
  assert.equal(JSON.parse(fs.readFileSync(doc,'utf8')).id,`did:web:demo-01.${HOST}`)
})

test('a second load writes nothing new and still verifies the Space readback', async t=>{
  const {home,pds}=await makeHome(t)
  await examples.load(home)
  const before=pds.state.calls.length
  const again=await examples.load(home)
  assert.deepEqual({created:again.created,admitted:again.admitted,written:again.written},
    {created:[],admitted:[],written:0})
  assert.equal(again.blobs,29)
  assert.equal(pds.state.calls.slice(before).some(call=>call.nsid==='com.atproto.space.putRecord'),false)
  assert.equal(pds.state.calls.slice(before).some(call=>call.nsid==='com.atproto.repo.uploadBlob'),false)
  assert.equal(pds.state.records.size,21,'twenty example records plus the real member')
})

test('every credential read asks for a record MAC under its own fresh key share', async t=>{
  const {home,pds}=await makeHome(t)
  const result=await examples.load(home)
  // Ten profiles, ten listings, ten repo listings and twenty-nine blobs.
  assert.equal(result.blobs,29)
  assert.equal(pds.state.macShares.length,59)
  assert.deepEqual([...new Set(pds.state.macShares.map(share=>share.repo))].sort(),demoDids().sort())
  assert.equal(new Set(pds.state.macShares.map(share=>share.keyShare)).size,59,
    'no key share is used for two reads')
})

test('a credential read is keyed to that example\'s own published key agreement key', async t=>{
  const {home,pds}=await makeHome(t)
  await examples.load(home)
  const state=examples.loadState(home)
  const item=state.accounts[6]
  const request=await examples.recordMacRequest(home,item)
  assert.equal(parseMacRequest(request.header,RECORD_MAC_PROFILE).keyShare,request.keyShare)
  assert.equal(parseMacRequest(request.header,'atproto-space-commit'),undefined)
  // Only the example's own key agreement key derives the secret this reader holds.
  assert.deepEqual(decapsulate(pds.state.accounts.get(item.did).kem,request.keyShare),request.sharedSecret)
  assert.notDeepEqual(decapsulate(pds.state.accounts.get(state.accounts[7].did).kem,request.keyShare),
    request.sharedSecret)
})

test('a document without a key agreement key is named, not read past', async t=>{
  const {home}=await makeHome(t)
  const item=examples.identity(home,'03')
  const doc=examples.initialDoc(home,{...item,initialPublicKey:'did:key:zQ3shTESTTESTTESTTESTTESTTESTTESTTESTTESTTESTT'})
  assert.throws(()=>examples.kemKey(doc,item.did),/names no P-256 #atproto_kem key/)
  assert.throws(()=>examples.kemKey(null,item.did),/names no P-256 #atproto_kem key/)
  // The signing key of the same document is secp256k1, so it is no key agreement key.
  assert.throws(()=>examples.kemKey({id:item.did,verificationMethod:[
    {...doc.verificationMethod[0],id:`${item.did}#atproto_kem`}]},item.did),
    /names no P-256 #atproto_kem key/)
})

test('an edited example record is reported, never overwritten', async t=>{
  const {home,pds}=await makeHome(t)
  await examples.load(home)
  const did=examples.exampleDid('04',HOST)
  const key=`${did}|${examples.PROFILE}|self`
  pds.state.records.set(key,{...pds.state.records.get(key),about:'Edited by hand'})
  await assert.rejects(examples.load(home),/Refusing to overwrite the edited profile/)
  assert.equal(pds.state.records.get(key).about,'Edited by hand')
})

test('an existing account on an example handle stops the load before any write', async t=>{
  const {home,pds,dir}=await makeHome(t)
  addActor(dir,'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb',`demo-07.${HOST}`)
  await assert.rejects(examples.load(home),/Refusing an existing account or document for example 07/)
  assert.equal(pds.state.accounts.size,0)
  assert.equal(fs.existsSync(path.join(dir,'data','examples','state.json')),false)
})

test('a changed fixture pack stops a rerun instead of rewriting live records', async t=>{
  const {home,dir}=await makeHome(t)
  await examples.load(home)
  const file=path.join(dir,'fixtures','demo-profiles.json')
  const fixture=JSON.parse(fs.readFileSync(file,'utf8'))
  fixture.accounts[0].profile.about='Fictional test couple. Rewritten.'
  fs.writeFileSync(file,JSON.stringify(fixture))
  const changed=openHome(dir)
  changed.docRetry={attempts:1,wait:0}
  changed.publicFetch=home.publicFetch
  await assert.rejects(examples.load(changed),/fixture pack changed/)
})

test('a home that does not publish a document says so instead of creating accounts', async t=>{
  const {home,pds}=await makeHome(t)
  home.publicFetch=async()=>new Response('',{status:502})
  await assert.rejects(examples.load(home),
    /does not publish demo-01\.pds\.example\.org\/\.well-known\/did\.json yet \(HTTP 502\)/)
  assert.equal(pds.state.accounts.size,0)
})

test('remove deletes exactly the ten and leaves the real member untouched', async t=>{
  const {home,pds,dir}=await makeHome(t)
  await examples.load(home)
  const before=pds.state.calls.length
  const result=await examples.remove(home)

  assert.equal(result.removed.length,10)
  assert.deepEqual(result.deactivated,[])
  assert.deepEqual([...pds.state.members.keys()],[REAL_MEMBER])
  assert.deepEqual([...pds.state.records.keys()],[REAL_RECORD])
  assert.equal(pds.state.accounts.size,0)
  assert.equal(fs.existsSync(path.join(dir,'data','examples','state.json')),false)
  assert.equal(fs.existsSync(path.join(dir,'data','examples','did')),true)
  assert.equal(fs.readdirSync(path.join(dir,'data','examples','did')).length,0)

  const touched=new Set(pds.state.calls.slice(before).map(call=>call.did).filter(Boolean))
  assert.deepEqual([...touched].filter(did=>!demoDids().includes(did)),[],
    'removal named no DID outside the ten examples')
  assert.equal(withActorDb(dir,db=>db.prepare('SELECT COUNT(*) AS n FROM actor').get().n),0)
})

test('remove on a PDS without account deletion empties and deactivates instead', async t=>{
  const {home,pds,dir}=await makeHome(t)
  await examples.load(home)
  pds.state.deleteAccountSupported=false
  const result=await examples.remove(home)
  assert.deepEqual(result.removed,[])
  assert.equal(result.deactivated.length,10)
  assert.deepEqual([...pds.state.records.keys()],[REAL_RECORD])
  assert.deepEqual([...pds.state.members.keys()],[REAL_MEMBER])
  for(const account of pds.state.accounts.values())assert.equal(account.activated,false)

  // Those handles are still taken, so the state stays and a later run finishes.
  assert.equal(fs.existsSync(path.join(dir,'data','examples','state.json')),true)
  pds.state.deleteAccountSupported=true
  const again=await examples.remove(home)
  assert.equal(again.removed.length,10)
  assert.deepEqual(again.deactivated,[])
  assert.equal(pds.state.accounts.size,0)
  assert.equal(fs.existsSync(path.join(dir,'data','examples','state.json')),false)
})

test('remove is a safe no-op when nothing was loaded', async t=>{
  const {home,pds}=await makeHome(t)
  const result=await examples.remove(home)
  assert.match(result.note,/No fictional examples are prepared/)
  assert.deepEqual([...pds.state.members.keys()],[REAL_MEMBER])
})

test('status reports the ten without writing anything', async t=>{
  const {home,pds}=await makeHome(t)
  assert.deepEqual(await examples.status(home),{prepared:false,space:SPACE})
  await examples.load(home)
  const before=pds.state.records.size
  const report=await examples.status(home)
  assert.equal(report.accounts.length,10)
  assert.deepEqual(report.accounts[0],{id:'01',handle:`demo-01.${HOST}`,did:`did:web:demo-01.${HOST}`,
    document:true,account:true,profile:true})
  assert.equal(pds.state.records.size,before)
})

test('the exact allowlist refuses every identity outside demo-01 to demo-10', async t=>{
  const {home}=await makeHome(t)
  for(const id of examples.EXAMPLE_IDS)
    assert.equal(examples.requireExample(home,examples.exampleDid(id,HOST)),id)
  for(const did of [`did:web:demo-11.${HOST}`,`did:web:demo-00.${HOST}`,`did:web:demo-1.${HOST}`,
    `did:web:demo-01.evil.${HOST}`,`did:web:demo-01.${HOST}.evil.test`,'did:web:demo-01.other.test',
    'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa',`did:web:michael.${HOST}`,`did:web:authority.${HOST}`,'',null]){
    assert.throws(()=>examples.requireExample(home,did),/not a fictional example identity/,String(did))
  }
})

test('the service auth token is signed by the example key the document publishes', async t=>{
  const {home}=await makeHome(t)
  const keypair=await Secp256k1Keypair.create({exportable:true})
  const item={...examples.identity(home,'02'),initialPublicKey:keypair.did()}
  const token=await examples.serviceJwt(item,keypair,'com.atproto.server.createAccount',`did:web:${HOST}`)
  const [header,payload,signature]=token.split('.')
  const claims=JSON.parse(Buffer.from(payload,'base64url').toString())
  assert.deepEqual({iss:claims.iss,aud:claims.aud,lxm:claims.lxm},
    {iss:`did:web:demo-02.${HOST}`,aud:`did:web:${HOST}`,lxm:'com.atproto.server.createAccount'})
  assert.ok(claims.exp>Math.floor(Date.now()/1000))
  const doc=examples.initialDoc(home,item)
  const published=`did:key:${doc.verificationMethod[0].publicKeyMultibase}`
  assert.equal(await verifySignature(published,Buffer.from(`${header}.${payload}`,'utf8'),
    Buffer.from(signature,'base64url')),true)
  assert.equal(await verifySignature(published,Buffer.from(`${header}.x${payload}`,'utf8'),
    Buffer.from(signature,'base64url')),false)
})

test('the published document names this home as the PDS and the handle as its alias', async t=>{
  const {home}=await makeHome(t)
  const item={...examples.identity(home,'05'),initialPublicKey:'did:key:zQ3shTESTTESTTESTTESTTESTTESTTESTTESTTESTTESTT'}
  const doc=examples.initialDoc(home,item)
  assert.equal(doc.id,`did:web:demo-05.${HOST}`)
  assert.deepEqual(doc.alsoKnownAs,[`at://demo-05.${HOST}`])
  assert.deepEqual(doc.service,[{id:`${item.did}#atproto_pds`,type:'AtprotoPersonalDataServer',
    serviceEndpoint:`https://${HOST}`}])
  const wrong={alsoKnownAs:[`at://demo-05.${HOST}`],verificationMethods:{atproto:'did:key:zQ3shX'},
    services:{atproto_pds:{type:'AtprotoPersonalDataServer',endpoint:'https://someone-else.example'}}}
  assert.throws(()=>examples.recommendedDoc(home,item,wrong),/unexpected service endpoint/)
})

test('the fixture pack is ten clearly fictional, active, attributed examples', async t=>{
  const {home}=await makeHome(t)
  assert.equal(home.fixtures.length,10)
  assert.equal(home.fixtures.filter(item=>item.demoVideo).length,1)
  assert.throws(()=>examples.checkFixtures({version:1,accounts:home.fixtures.map((item,index)=>
    index===3?{...item,profile:{...item.profile,example:false}}:item)}),/is not marked as an example/)
  assert.throws(()=>examples.checkFixtures({version:1,accounts:home.fixtures.map((item,index)=>
    index===5?{...item,listing:{...item.listing,status:'off'}}:item)}),/not an active open listing/)
  assert.throws(()=>examples.checkFixtures({version:1,accounts:home.fixtures.slice(0,9)}),
    /ten clearly fictional/)
})

test('each example gets its own deterministic abstract image and listing key', async t=>{
  const {home}=await makeHome(t)
  const images=home.fixtures.flatMap(item=>
    item.imageKinds.map((_kind,index)=>examples.syntheticPng(item.id,index+1).toString('hex')))
  assert.equal(images.length,28)
  assert.equal(new Set(images).size,28,'no two example images are the same')
  assert.equal(examples.syntheticPng('01',1).subarray(0,8).toString('hex'),'89504e470d0a1a0a')
  const keys=examples.EXAMPLE_IDS.map(examples.listingKey)
  assert.equal(new Set(keys).size,10)
  assert.ok(keys.every(key=>key.length===13&&/^[234567a-z]{13}$/.test(key)))
})

test('rebase keeps the ten identities, rewrites the saved state for the new Space and fixture pack, and lets load create the accounts again', async t=>{
  const {home,pds,dir}=await makeHome(t)
  await examples.load(home)
  const statePath=path.join(dir,'data','examples','state.json')
  const loaded=JSON.parse(fs.readFileSync(statePath,'utf8'))
  // What a restored alpha home holds: the alpha's Space address, an older fixture pack, and documents with the alpha PDS's keys.
  const alphaState={...loaded,spaceUri:SPACE.replace(/^at:space\/([^/]+)\/(.+)$/,'at://$1/space/$2'),fixtureDigest:'0'.repeat(64)}
  fs.writeFileSync(statePath,JSON.stringify(alphaState),{mode:0o600})
  assert.throws(()=>examples.loadState(home),/does not match this home/)
  const result=examples.rebaseState(home)
  assert.equal(result.accounts,10)
  const rebased=examples.loadState(home)
  assert.equal(rebased.spaceUri,SPACE)
  for(const [index,item] of rebased.accounts.entries()){
    assert.equal(item.password,loaded.accounts[index].password)
    assert.equal(item.initialPrivateKeyHex,loaded.accounts[index].initialPrivateKeyHex)
    assert.equal('finalDoc' in item,false)
    assert.deepEqual(examples.currentDoc(home,item),examples.initialDoc(home,item),'the document is back to its first form')
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(`${statePath}.before-rebase`,'utf8')),alphaState,'the old state is kept')
  // The new PDS has none of the accounts: a load creates them again and publishes the new keys.
  pds.state.accounts.clear()
  pds.state.sessions.clear()
  pds.state.members.delete(demoDids()[0])
  withActorDb(dir,db=>db.exec('DELETE FROM actor'))
  const again=await examples.load(home)
  assert.equal(again.created.length,10)
  // A home with another name, or an identity that is not one of the ten, is refused.
  fs.writeFileSync(statePath,JSON.stringify({...rebased,host:'other.example.org'}))
  assert.throws(()=>examples.rebaseState(home),/does not match this home/)
})
