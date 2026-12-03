#!/usr/bin/env node
// Optional operator command for one ODP home: load ten clearly fictional
// did:web demonstration identities, report them, or remove exactly those ten.
//
// It makes no public PLC write: every example identity is a did:web document
// this home serves itself. It touches no account, member or record outside the
// exact allowlist demo-01 ... demo-10 on this home's own PDS hostname.
import fs from 'node:fs'
import path from 'node:path'
import {createHash, randomBytes} from 'node:crypto'
import {deflateSync} from 'node:zlib'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {P256Keypair, Secp256k1Keypair} from '@atproto/crypto'
import {RECORD_MAC_PROFILE, createSpaceSigHeaders, encapsulate, formatMacRequest,
  isP256DidKey} from '@atproto/space'

export const PROFILE='com.opendatingprotocol.profile'
export const LISTING='com.opendatingprotocol.listing'
export const PROVENANCE='https://opendatingprotocol.com'
export const EXAMPLE_IDS=Array.from({length:10},(_value,index)=>String(index+1).padStart(2,'0'))
// The one exact allowlist. Every write and every removal is checked against it.
export const EXAMPLE_LABEL=/^demo-(0[1-9]|10)$/
const ALPHABET='234567abcdefghijklmnopqrstuvwxyz'
const DEFAULT_CONFIG_DIR='/etc/open-dating-protocol'
const DEFAULT_DATA_DIR='/var/lib/open-dating-protocol'
const VIDEO_MAX_BYTES=16*1024*1024
const DOC_CONTEXT=['https://www.w3.org/ns/did/v1']
const IMAGE_ALT=index=>`Abstract fictional test image ${index}`
const VIDEO_ALT='A moving geometric test pattern with no people or speech.'
const VIDEO_MS=3000

export class ExampleError extends Error {}

function fail(message){throw new ExampleError(message)}

export function exampleLabel(id){return `demo-${id}`}
export function exampleHandle(id,host){return `${exampleLabel(id)}.${host}`}
export function exampleDid(id,host){return `did:web:${exampleHandle(id,host)}`}
// A domain the operator owns and never routes mail for, so no bounce can leave.
export function exampleEmail(id,host){return `${exampleLabel(id)}@examples.${host}`}

export function listingKey(id){
  let value=(1700000000000000n<<10n)|BigInt(Number(id))
  let result=''
  for(let index=0;index<13;index++){result=ALPHABET[Number(value&31n)]+result;value>>=5n}
  return result
}

const canonical=value=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)
  ?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a.localeCompare(b))):item)
export const equals=(left,right)=>canonical(left)===canonical(right)
const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64url')

function pngChunk(kind,content){
  const head=Buffer.alloc(4)
  head.writeUInt32BE(content.length)
  const body=Buffer.concat([Buffer.from(kind,'ascii'),content])
  const crc=Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body)>>>0)
  return Buffer.concat([head,body,crc])
}
function crc32(bytes){
  let value=0xffffffff
  for(const byte of bytes){
    value^=byte
    for(let bit=0;bit<8;bit++)value=(value>>>1)^(0xedb88320&-(value&1))
  }
  return (value^0xffffffff)>>>0
}
/** A deterministic abstract image: visibly test data, never a human face. */
export function syntheticPng(id,index){
  const digest=createHash('sha256').update(`odp-demo-${id}-${index}`).digest()
  const colors=[0,3,6].map(offset=>[...digest.subarray(offset,offset+3)].map(byte=>80+byte%150))
  const rows=[]
  for(let y=0;y<64;y++){
    const row=Buffer.alloc(1+64*3)
    for(let x=0;x<64;x++){
      const color=colors[(Math.floor(x/12)+Math.floor(y/12))%colors.length]
      row[1+x*3]=color[0];row[1+x*3+1]=color[1];row[1+x*3+2]=color[2]
    }
    rows.push(row)
  }
  const header=Buffer.alloc(13)
  header.writeUInt32BE(64,0);header.writeUInt32BE(64,4)
  header[8]=8;header[9]=2
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    pngChunk('IHDR',header),pngChunk('IDAT',deflateSync(Buffer.concat(rows))),pngChunk('IEND',Buffer.alloc(0))])
}

function envFile(file){
  if(!fs.existsSync(file))fail(`Missing ODP home configuration: ${file}`)
  const entries={}
  for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/)){
    const match=/^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line)
    if(match)entries[match[1]]=match[2].replace(/^['"]|['"]$/g,'')
  }
  return entries
}

/** The installers put the fixture pack beside this file; a checkout has fixtures/. */
export function defaultFixtureDir(){
  for(const candidate of ['./','../../fixtures/']){
    const dir=fileURLToPath(new URL(candidate,import.meta.url))
    if(fs.existsSync(path.join(dir,'demo-profiles.json')))return dir
  }
  return fail("Missing the fictional fixture pack; reinstall this home's example files")
}
function fixtureFile(dir,name){
  const file=path.join(dir,name)
  if(!fs.existsSync(file))fail(`Missing fictional fixture ${name} in ${dir}`)
  return file
}

export function checkFixtures(fixtures){
  if(fixtures.version!==1||fixtures.accounts?.length!==10)fail('Expected ten clearly fictional examples')
  for(const [index,item] of fixtures.accounts.entries()){
    const id=EXAMPLE_IDS[index]
    if(item.id!==id)fail('The fictional fixture pack is not numbered 01 to 10')
    if(item.profile?.example!==true||item.listing?.example!==true)
      fail(`Fictional example ${id} is not marked as an example`)
    if(item.profile?.$type!==PROFILE)fail(`Fictional example ${id} has the wrong profile type`)
    if(!Array.isArray(item.imageKinds)||item.imageKinds.some(kind=>typeof kind!=='string'))
      fail(`Fictional example ${id} has no list of image kinds`)
    if(!/^Example: /.test(item.profile.displayName||''))fail(`Fictional example ${id} is not named as an example`)
    if(!/^Fictional example: /.test(item.listing.headline||''))fail(`Fictional example ${id} has no example headline`)
    if(item.listing.status!=='on'||item.listing.timing?.kind!=='open')
      fail(`Fictional example ${id} is not an active open listing`)
    if(item.listing.createdBy!==PROVENANCE)fail(`Fictional example ${id} has the wrong provenance`)
  }
  return fixtures.accounts
}

/** Read this home's own root-only configuration. No endpoint is ever an argument. */
export function loadHome({configDir=DEFAULT_CONFIG_DIR,dataDir=DEFAULT_DATA_DIR,
    fixtureDir=defaultFixtureDir()}={}){
  if(configDir===DEFAULT_CONFIG_DIR&&process.getuid?.()!==0)
    fail('Run the example command as root on the ODP home')
  const pdsEnv=envFile(path.join(configDir,'pds.env'))
  const authorityEnv=envFile(path.join(configDir,'authority.env'))
  const admissionEnv=envFile(path.join(configDir,'admission.env'))
  const spaceConfig=JSON.parse(fs.readFileSync(path.join(configDir,'space.json'),'utf8'))
  const host=pdsEnv.PDS_HOSTNAME
  const localPds=admissionEnv.ODP_PDS_URL
  const space=spaceConfig.spaceUri
  const authorityDid=spaceConfig.authorityDid
  if(!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host||''))fail('Invalid PDS hostname in this home')
  if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(localPds||''))fail('The PDS endpoint of this home must be loopback')
  if(!authorityDid?.startsWith('did:')||
     space!==`at:space/${authorityDid}/com.opendatingprotocol.datingSpace/main`)
    fail('Invalid canonical dating Space configuration')
  if(!pdsEnv.PDS_ADMIN_PASSWORD||!authorityEnv.ODP_SPACE_AUTHORITY_PASSWORD)
    fail('The PDS admin key or Space authority password is absent')
  const accountDb=path.join(dataDir,'pds','account.sqlite')
  if(!fs.existsSync(accountDb))fail(`This home has no PDS account database at ${accountDb}`)
  const fixturePath=fixtureFile(fixtureDir,'demo-profiles.json')
  const videoPath=fixtureFile(fixtureDir,'demo-clip.mp4')
  const fixtureBytes=fs.readFileSync(fixturePath)
  const fixtures=checkFixtures(JSON.parse(fixtureBytes.toString('utf8')))
  const video=fs.readFileSync(videoPath)
  if(video.length<1||video.length>VIDEO_MAX_BYTES||video.subarray(4,8).toString('ascii')!=='ftyp')
    fail('The fictional video fixture is missing or invalid')
  const root=path.join(dataDir,'examples')
  return {
    host,publicPds:`https://${host}`,localPds,space,authorityDid,
    authorityHandle:spaceConfig.authorityHandle||`authority.${host}`,
    authorityPassword:authorityEnv.ODP_SPACE_AUTHORITY_PASSWORD,
    adminPassword:pdsEnv.PDS_ADMIN_PASSWORD,
    fixtures,video,
    fixtureDigest:createHash('sha256').update(fixtureBytes).digest('hex'),
    root,docsRoot:path.join(root,'did'),statePath:path.join(root,'state.json'),accountDb,
    // How this home's own published documents are read back from outside.
    publicFetch:fetch,docRetry:{attempts:12,wait:5000},
  }
}

export function identity(home,id){
  return {id,did:exampleDid(id,home.host),handle:exampleHandle(id,home.host),
    email:exampleEmail(id,home.host)}
}
export function docPath(home,id){return path.join(home.docsRoot,exampleHandle(id,home.host),'did.json')}
export function profileUri(home,did){return `${home.space}/${did}/${PROFILE}/self`}

/** Refuse any DID that is not one of the exact ten identities of this home. */
export function requireExample(home,did){
  const match=/^did:web:([a-z0-9-]+)\.(.+)$/.exec(did||'')
  if(!match||match[2]!==home.host||!EXAMPLE_LABEL.test(match[1]))
    fail(`Refusing to act on ${did}, which is not a fictional example identity of this home`)
  return match[1].slice('demo-'.length)
}

function atomicJson(file,value,mode){
  const temporary=`${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  fs.writeFileSync(temporary,JSON.stringify(value)+'\n',{flag:'wx',mode})
  try{fs.renameSync(temporary,file);fs.chmodSync(file,mode)}finally{fs.rmSync(temporary,{force:true})}
}

export function openAccounts(home){
  const db=new DatabaseSync(home.accountDb,{readOnly:true})
  const byHandle=db.prepare('SELECT did,handle FROM actor WHERE lower(handle)=lower(?)')
  const byDid=db.prepare('SELECT did,handle FROM actor WHERE did=?')
  return {
    close:()=>db.close(),
    /** The actor row of one example, after refusing any collision with another account. */
    row(item){
      const handleRow=byHandle.get(item.handle)
      const didRow=byDid.get(item.did)
      if((handleRow&&handleRow.did!==item.did)||(didRow&&didRow.handle!==item.handle))
        fail(`Refusing an account collision for fictional example ${item.id}`)
      return didRow??null
    },
    taken(item){return Boolean(byHandle.get(item.handle)||byDid.get(item.did))},
  }
}

export function loadState(home){
  if(!fs.existsSync(home.statePath))return null
  const state=JSON.parse(fs.readFileSync(home.statePath,'utf8'))
  if(state.version!==1||state.host!==home.host||state.spaceUri!==home.space||
     state.accounts?.length!==10)fail('Existing example state does not match this home')
  if(state.fixtureDigest!==home.fixtureDigest)
    fail('The fictional fixture pack changed; remove the examples before loading the new revision')
  for(const [index,item] of state.accounts.entries()){
    const expected=identity(home,EXAMPLE_IDS[index])
    if(item.id!==expected.id||item.did!==expected.did||item.handle!==expected.handle)
      fail('Example state identity mismatch')
    requireExample(home,item.did)
  }
  return state
}
export function saveState(home,state){atomicJson(home.statePath,state,0o600)}

/**
 * For a home that moves to a new Spaces release on the same hostname (the alpha to the beta): keep the ten identities
 * (their keys, passwords and handles) and make `load` build their accounts and records again. The saved state names the
 * old Space address and fixture pack, and each published document holds the signing key the old PDS made, so the
 * state is rewritten for this home and each document goes back to its first form, which the new PDS can verify
 * when it creates the account. The state as it was is kept beside it.
 */
export function rebaseState(home){
  if(!fs.existsSync(home.statePath))fail('There is no example state to rebase')
  const state=JSON.parse(fs.readFileSync(home.statePath,'utf8'))
  if(state.version!==1||state.host!==home.host||state.accounts?.length!==10)
    fail('Existing example state does not match this home')
  for(const [index,item] of state.accounts.entries()){
    const expected=identity(home,EXAMPLE_IDS[index])
    if(item.id!==expected.id||item.did!==expected.did||item.handle!==expected.handle)
      fail('Example state identity mismatch')
    requireExample(home,item.did)
  }
  const backup=`${home.statePath}.before-rebase`
  if(!fs.existsSync(backup))atomicJson(backup,state,0o600)
  for(const item of state.accounts)writeDoc(home,item,initialDoc(home,item),[initialDoc(home,item),item.finalDoc])
  const next={...state,spaceUri:home.space,fixtureDigest:home.fixtureDigest,
    accounts:state.accounts.map(({finalDoc,...rest})=>rest)}
  saveState(home,next)
  return {accounts:next.accounts.length,backup}
}

export function didDoc(item,verificationMethods,publicPds){
  return {'@context':DOC_CONTEXT,id:item.did,alsoKnownAs:[`at://${item.handle}`],
    verificationMethod:Object.entries(verificationMethods).sort(([a],[b])=>a.localeCompare(b)).map(([name,key])=>({
      id:`${item.did}#${name}`,type:'Multikey',controller:item.did,
      publicKeyMultibase:key.slice('did:key:'.length)})),
    service:[{id:`${item.did}#atproto_pds`,type:'AtprotoPersonalDataServer',serviceEndpoint:publicPds}]}
}
export function initialDoc(home,item){return didDoc(item,{atproto:item.initialPublicKey},home.publicPds)}

/** Turn the PDS's own recommendation into this home's did:web document. */
export function recommendedDoc(home,item,recommended){
  const aka=recommended?.alsoKnownAs||[]
  const methods=recommended?.verificationMethods||{}
  const services=recommended?.services||{}
  if(aka.length!==1||aka[0]!==`at://${item.handle}`)
    fail(`The PDS recommended an unexpected handle for fictional example ${item.id}`)
  if(services.atproto_pds?.type!=='AtprotoPersonalDataServer'||
     services.atproto_pds?.endpoint!==home.publicPds)
    fail(`The PDS recommended an unexpected service endpoint for fictional example ${item.id}`)
  if(!/^did:key:z[A-Za-z0-9]+$/.test(methods.atproto||''))
    fail(`The PDS recommended no signing key for fictional example ${item.id}`)
  for(const key of Object.values(methods))
    if(!/^did:key:z[A-Za-z0-9]+$/.test(key))fail(`Invalid recommended key for fictional example ${item.id}`)
  return didDoc(item,methods,home.publicPds)
}

export function currentDoc(home,item){
  const file=docPath(home,item.id)
  return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null
}
export function writeDoc(home,item,doc,allowedPrevious){
  const old=currentDoc(home,item)
  if(old&&!allowedPrevious.some(value=>value&&equals(old,value)))
    fail(`Refusing an edited DID document for fictional example ${item.id}`)
  if(!old||!equals(old,doc)){
    fs.mkdirSync(path.dirname(docPath(home,item.id)),{recursive:true,mode:0o755})
    fs.chmodSync(path.dirname(docPath(home,item.id)),0o755)
    atomicJson(docPath(home,item.id),doc,0o644)
    return true
  }
  return false
}

export function createClient(base,{fetchImpl=fetch,timeout=20000}={}){
  async function send(nsid,{method='GET',body,token,admin,bytes,mime,headers={}}={}){
    const sent={...headers}
    if(token)sent.authorization=`Bearer ${token}`
    if(admin)sent.authorization=`Basic ${Buffer.from(`admin:${admin}`).toString('base64')}`
    if(body!==undefined)sent['content-type']='application/json'
    if(bytes)sent['content-type']=mime
    const response=await fetchImpl(`${base}/xrpc/${nsid}`,{method,headers:sent,
      body:bytes??(body===undefined?undefined:JSON.stringify(body)),signal:AbortSignal.timeout(timeout)})
    return response
  }
  async function json(nsid,options={}){
    const response=await send(nsid,options)
    const text=await response.text()
    let data={}
    if(text){try{data=JSON.parse(text)}catch{data={}}}
    if(!response.ok){
      const error=new ExampleError(`${nsid} HTTP ${response.status}: ${data.error||''} ${data.message||''}`.trim())
      error.status=response.status
      error.code=data.error
      throw error
    }
    return data
  }
  async function blob(nsid,options={}){
    const response=await send(nsid,options)
    const buffer=Buffer.from(await response.arrayBuffer())
    if(!response.ok){
      const error=new ExampleError(`${nsid} HTTP ${response.status}`)
      error.status=response.status
      throw error
    }
    return {bytes:buffer,contentType:response.headers.get('content-type')}
  }
  return {base,json,blob}
}

const absent=error=>error.status===404||['RecordNotFound','RepoNotFound','SpaceNotFound'].includes(error.code)

async function recordOrNull(client,{space,repo,collection,rkey,token,headers}){
  try{
    const query=new URLSearchParams({space,repo,collection,rkey})
    return (await client.json(`com.atproto.space.getRecord?${query}`,{token,headers})).value
  }catch(error){
    if(absent(error))return null
    throw error
  }
}

async function session(client,identifier,password){
  return client.json('com.atproto.server.createSession',{method:'POST',body:{identifier,password}})
}
export async function memberSession(client,item){
  const result=await session(client,item.handle,item.password)
  if(result.did!==item.did)fail(`Fictional example ${item.id} signed in as another identity`)
  return result
}
export async function authoritySession(home,client){
  const result=await session(client,home.authorityHandle,home.authorityPassword)
  if(result.did!==home.authorityDid)fail('The dating Space authority signed in as another identity')
  return result
}

/** A service-auth JWT signed by the example's own did:web key, as createAccount requires. */
export async function serviceJwt(item,keypair,lxm,audience){
  const payload={iss:item.did,aud:audience,lxm,
    iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+300,
    jti:randomBytes(16).toString('hex')}
  const data=`${b64({typ:'JWT',alg:'ES256K'})}.${b64(payload)}`
  const signature=await keypair.sign(Buffer.from(data,'utf8'))
  return `${data}.${Buffer.from(signature).toString('base64url')}`
}

export function expectedProfile(home,item,images,video){
  const profile={...item.profile}
  if(images.length){
    profile.images=images.map((image,index)=>({image,kind:item.imageKinds[index],alt:IMAGE_ALT(index+1)}))
    profile.picture=images[0]
    profile.pictureKind=item.imageKinds[0]
  }
  if(video){
    if(!images.length)fail(`Fictional example ${item.id} needs a poster image for its test video`)
    profile.videos=[{video,poster:images[0],durationMs:VIDEO_MS,alt:VIDEO_ALT}]
  }
  return profile
}
export function expectedListing(home,item,did){
  return {$type:LISTING,profile:profileUri(home,did),...item.listing}
}

const withoutMedia=record=>{
  const {images,picture,pictureKind,videos,...rest}=record
  return rest
}
/**
 * Compare a stored record with the fixture without predicting blob addresses.
 * Blob metadata is compared by kind, alt text, type and byte length instead.
 */
export function storedProfileMatches(home,item,stored,media){
  if(!equals(withoutMedia(stored),withoutMedia(expectedProfile(home,item,[],null))))return false
  const images=stored.images||[]
  if(images.length!==item.imageKinds.length)return false
  for(const [index,entry] of images.entries()){
    if(entry.kind!==item.imageKinds[index]||entry.alt!==IMAGE_ALT(index+1))return false
    if(entry.image?.mimeType!=='image/png'||entry.image?.size!==media.images[index].length)return false
  }
  if(images.length){
    if(!equals(stored.picture,images[0].image)||stored.pictureKind!==item.imageKinds[0])return false
  }else if(stored.picture!==undefined||stored.pictureKind!==undefined)return false
  const videos=stored.videos||[]
  if(videos.length!==(item.demoVideo?1:0))return false
  if(videos.length){
    if(videos[0].video?.mimeType!=='video/mp4'||videos[0].video?.size!==media.video.length)return false
    if(!equals(videos[0].poster,images[0].image))return false
    if(videos[0].durationMs!==VIDEO_MS||videos[0].alt!==VIDEO_ALT)return false
  }
  return true
}

export function exampleMedia(home,item){
  return {images:item.imageKinds.map((_kind,index)=>syntheticPng(item.id,index+1)),
    video:item.demoVideo?home.video:null}
}

async function uploadBlob(client,token,bytes,mime){
  const result=await client.json('com.atproto.repo.uploadBlob',{method:'POST',token,bytes,mime})
  if(result.blob?.mimeType!==mime||result.blob?.size!==bytes.length)
    fail('The PDS returned unexpected blob metadata for a fictional example')
  return result.blob
}

// --- the steps of one load ---------------------------------------------------

/** Mint ten identities and publish their first did:web documents. No PLC write. */
export async function prepareIdentities(home,accounts){
  let state=loadState(home)
  if(!state){
    for(const id of EXAMPLE_IDS){
      const item=identity(home,id)
      if(accounts.taken(item)||fs.existsSync(docPath(home,id)))
        fail(`Refusing an existing account or document for example ${id}`)
    }
    fs.mkdirSync(home.docsRoot,{recursive:true,mode:0o755})
    fs.chmodSync(home.root,0o751)
    fs.chmodSync(home.docsRoot,0o755)
    const prepared=[]
    for(const id of EXAMPLE_IDS){
      const key=await Secp256k1Keypair.create({exportable:true})
      prepared.push({...identity(home,id),password:randomBytes(32).toString('hex'),
        initialPublicKey:key.did(),initialPrivateKeyHex:Buffer.from(await key.export()).toString('hex')})
    }
    state={version:1,host:home.host,spaceUri:home.space,fixtureDigest:home.fixtureDigest,accounts:prepared}
    saveState(home,state)
  }
  for(const item of state.accounts){
    accounts.row(item)
    writeDoc(home,item,item.finalDoc??initialDoc(home,item),[initialDoc(home,item),item.finalDoc])
  }
  return state
}

/** Prove the home itself publishes each document before the PDS has to resolve it. */
export async function checkPublishedDocs(home,state){
  const fetchImpl=home.publicFetch
  const {attempts,wait}=home.docRetry
  for(const item of state.accounts){
    const expected=currentDoc(home,item)
    let lastError='no response'
    for(let attempt=1;attempt<=attempts;attempt++){
      try{
        const response=await fetchImpl(`https://${item.handle}/.well-known/did.json`,
          {headers:{accept:'application/did+ld+json,application/json'},signal:AbortSignal.timeout(20000)})
        if(response.ok){
          const published=JSON.parse(await response.text())
          if(equals(published,expected))break
          lastError='the published document differs from the prepared one'
        }else lastError=`HTTP ${response.status}`
      }catch(error){lastError=error.message}
      if(attempt===attempts)
        fail(`This home does not publish ${item.handle}/.well-known/did.json yet (${lastError}). `+
          'Point *.'+home.host+' DNS at this server and reinstall the HTTPS proxy, which serves these documents.')
      await new Promise(resolve=>setTimeout(resolve,wait))
    }
  }
}

/**
 * Create and activate the ten accounts. Sessions are returned in memory only;
 * the state file on disk never holds a token.
 */
export async function ensureAccounts(home,client,state,accounts){
  const created=[]
  const sessions=new Map()
  for(const item of state.accounts){
    requireExample(home,item.did)
    if(!accounts.row(item)){
      const invite=await client.json('com.atproto.server.createInviteCode',
        {method:'POST',body:{useCount:1},admin:home.adminPassword})
      const keypair=await Secp256k1Keypair.import(Buffer.from(item.initialPrivateKeyHex,'hex'),{exportable:true})
      if(keypair.did()!==item.initialPublicKey)fail(`Example ${item.id} has an inconsistent stored key`)
      const token=await serviceJwt(item,keypair,'com.atproto.server.createAccount',`did:web:${home.host}`)
      const account=await client.json('com.atproto.server.createAccount',{method:'POST',token,body:{
        did:item.did,handle:item.handle,email:item.email,password:item.password,inviteCode:invite.code}}).catch(error=>{
          // This home serves the document, but the PDS resolves it over the public
          // name, so it needs its own route back to this host.
          if(error.status===400||error.status===401)
            fail(`${error.message}. This home already serves https://${item.handle}/.well-known/did.json; `+
              'check that the PDS container itself can fetch that URL.')
          throw error
        })
      if(account.did!==item.did)fail(`The PDS created another identity for example ${item.id}`)
      created.push(item.id)
    }
    const account=await memberSession(client,item)
    const status=await client.json('com.atproto.server.checkAccountStatus',{token:account.accessJwt})
    if(!status.activated){
      const recommended=await client.json('com.atproto.identity.getRecommendedDidCredentials',{token:account.accessJwt})
      const doc=recommendedDoc(home,item,recommended)
      writeDoc(home,item,doc,[initialDoc(home,item),item.finalDoc,doc])
      item.finalDoc=doc
      saveState(home,state)
      await checkPublishedDocs(home,{accounts:[item]})
      await client.json('com.atproto.server.activateAccount',{method:'POST',token:account.accessJwt})
    }
    const final=await client.json('com.atproto.server.checkAccountStatus',{token:account.accessJwt})
    if(!final.activated||final.validDid===false)
      fail(`Fictional example ${item.id} is not an activated account with a valid did:web document`)
    sessions.set(item.id,account.accessJwt)
  }
  return {created,sessions}
}

/** Admit exactly the ten to the canonical Space, leaving every other member alone. */
export async function ensureMembers(home,client,state,authority){
  const wanted=new Set(state.accounts.map(item=>item.did))
  const seen=new Map()
  let cursor
  do{
    const query=new URLSearchParams({space:home.space,limit:'100'})
    if(cursor)query.set('cursor',cursor)
    const page=await client.json(`com.atproto.memberspace.listMembers?${query}`,{token:authority.accessJwt})
    for(const member of page.members||[])seen.set(member.did,member)
    cursor=page.cursor
  }while(cursor)
  for(const [did,member] of seen){
    if(wanted.has(did)&&(!member.read||!member.write))
      fail(`Refusing to overwrite the changed membership of fictional example ${did}`)
  }
  const missing=state.accounts.filter(item=>!seen.has(item.did)).map(item=>item.did).sort()
  if(missing.length){
    for(const did of missing)requireExample(home,did)
    await client.json('com.atproto.memberspace.putMembers',{method:'POST',token:authority.accessJwt,body:{
      space:home.space,members:missing.map(did=>({$type:'com.atproto.memberspace.defs#member',
        did,read:true,write:true}))}})
  }
  return missing
}

export async function ensureRecords(home,client,state,sessions){
  let written=0
  for(const [index,item] of state.accounts.entries()){
    const fixture=home.fixtures[index]
    const media=exampleMedia(home,fixture)
    const token=sessions.get(item.id)
    if(!token)fail(`Fictional example ${item.id} has no session`)
    const common={space:home.space,repo:item.did,token}
    const storedProfile=await recordOrNull(client,{...common,collection:PROFILE,rkey:'self'})
    if(storedProfile){
      if(!storedProfileMatches(home,fixture,storedProfile,media))
        fail(`Refusing to overwrite the edited profile of fictional example ${item.id}`)
    }else{
      const images=[]
      for(const bytes of media.images)images.push(await uploadBlob(client,token,bytes,'image/png'))
      const video=media.video?await uploadBlob(client,token,media.video,'video/mp4'):null
      const record=expectedProfile(home,fixture,images,video)
      await client.json('com.atproto.space.putRecord',{method:'POST',token,body:{
        space:home.space,repo:item.did,collection:PROFILE,rkey:'self',record,validate:false}})
      const readBack=await recordOrNull(client,{...common,collection:PROFILE,rkey:'self'})
      if(!equals(readBack,record))fail(`The PDS did not store the profile of fictional example ${item.id}`)
      written++
    }
    const listing=expectedListing(home,fixture,item.did)
    const rkey=listingKey(item.id)
    const storedListing=await recordOrNull(client,{...common,collection:LISTING,rkey})
    if(storedListing){
      if(!equals(storedListing,listing))
        fail(`Refusing to overwrite the edited listing of fictional example ${item.id}`)
    }else{
      await client.json('com.atproto.space.putRecord',{method:'POST',token,body:{
        space:home.space,repo:item.did,collection:LISTING,rkey,record:listing,validate:false}})
      const readBack=await recordOrNull(client,{...common,collection:LISTING,rkey})
      if(!equals(readBack,listing))fail(`The PDS did not store the listing of fictional example ${item.id}`)
      written++
    }
  }
  return written
}

/** The key agreement key one example's own did:web document publishes. */
export function kemKey(doc,did){
  const method=doc?.verificationMethod?.find(entry=>entry.id===`${did}#atproto_kem`)
  const key=method?.publicKeyMultibase?`did:key:${method.publicKeyMultibase}`:null
  if(!key||!isP256DidKey(key))
    fail(`The published document of ${did} names no P-256 #atproto_kem key, `+
      'so the Space can authenticate no answer it gives a credential')
  return key
}

/**
 * A credential read also has to request the MAC the Space answers with, keyed by
 * a key share this reader encapsulates against the repo's own key agreement key.
 * Without the request the Space refuses the read with InvalidSpaceMac. The key
 * share is ephemeral, so every single read asks for its own.
 */
export async function recordMacRequest(home,item){
  const encapsulation=await encapsulate(kemKey(currentDoc(home,item),item.did))
  return {...encapsulation,header:formatMacRequest(RECORD_MAC_PROFILE,encapsulation.keyShare)}
}

/** The reader a client actually uses: one Space credential of the Space authority. */
export async function spaceReader(home,client,authority){
  const query=new URLSearchParams({space:home.space})
  const delegation=await client.json(`com.atproto.space.getDelegationToken?${query}`,{token:authority.accessJwt})
  if(!delegation.token)fail('The dating Space authority received no delegation token')
  const keypair=await P256Keypair.create()
  const grant=await client.json('com.atproto.space.authorizeSpaceSync',{method:'POST',body:{
    space:home.space,credentialKey:keypair.did(),delegationToken:delegation.token}})
  // One set of headers for one read of one example's repo.
  return async item=>({
    ...(await createSpaceSigHeaders({authorization:`Atproto-Space-Credential ${grant.credential}`,
      audience:item.did,keypair})).headers,
    'accept-signature':(await recordMacRequest(home,item)).header,
  })
}

/** Read every fictional record and blob back out of the Space before reporting success. */
export async function verifyReadback(home,client,state,authority){
  const headersFor=await spaceReader(home,client,authority)
  let blobs=0
  for(const [index,item] of state.accounts.entries()){
    const fixture=home.fixtures[index]
    const media=exampleMedia(home,fixture)
    const profile=await recordOrNull(client,{space:home.space,repo:item.did,collection:PROFILE,rkey:'self',
      headers:await headersFor(item)})
    if(!profile)fail(`A client credential cannot read the profile of fictional example ${item.id}`)
    if(!storedProfileMatches(home,fixture,profile,media))
      fail(`The Space returned an unexpected profile for fictional example ${item.id}`)
    const listing=await recordOrNull(client,{space:home.space,repo:item.did,collection:LISTING,
      rkey:listingKey(item.id),headers:await headersFor(item)})
    if(!equals(listing,expectedListing(home,fixture,item.did)))
      fail(`The Space returned an unexpected listing for fictional example ${item.id}`)
    const query=new URLSearchParams({space:home.space,repo:item.did,collection:LISTING,limit:'10'})
    const page=await client.json(`com.atproto.space.listRecords?${query}`,{headers:await headersFor(item)})
    if(!(page.records||[]).some(record=>record.rkey===listingKey(item.id)))
      fail(`The listing of fictional example ${item.id} is absent from its Space repo listing`)
    const expectedBlobs=[...(profile.images||[]).map((entry,position)=>[entry.image,'image/png',media.images[position]]),
      ...(profile.videos||[]).map(entry=>[entry.video,'video/mp4',media.video])]
    for(const [blob,mime,bytes] of expectedBlobs){
      const params=new URLSearchParams({space:home.space,repo:item.did,cid:blob.ref.$link})
      const result=await client.blob(`com.atproto.space.getBlob?${params}`,{headers:await headersFor(item)})
      if(result.contentType!==mime||!result.bytes.equals(bytes))
        fail(`The Space returned unexpected ${mime} bytes for fictional example ${item.id}`)
      blobs++
    }
  }
  return blobs
}

export async function load(home,{client=createClient(home.localPds)}={}){
  const accounts=openAccounts(home)
  try{
    const state=await prepareIdentities(home,accounts)
    await checkPublishedDocs(home,state)
    const {created,sessions}=await ensureAccounts(home,client,state,accounts)
    const authority=await authoritySession(home,client)
    const admitted=await ensureMembers(home,client,state,authority)
    const written=await ensureRecords(home,client,state,sessions)
    const blobs=await verifyReadback(home,client,state,authority)
    return {created,admitted,written,blobs,space:home.space,
      handles:state.accounts.map(item=>item.handle)}
  }finally{accounts.close()}
}

export async function status(home,{client=createClient(home.localPds)}={}){
  const accounts=openAccounts(home)
  try{
    const state=loadState(home)
    if(!state)return {prepared:false,space:home.space}
    const report=[]
    for(const item of state.accounts){
      const row=accounts.row(item)
      let profile=null
      if(row){
        try{
          const account=await memberSession(client,item)
          profile=await recordOrNull(client,{space:home.space,repo:item.did,
            collection:PROFILE,rkey:'self',token:account.accessJwt})
        }catch(error){
          // A reported state is never worth an error; an unreadable example is just absent.
          if(!absent(error)&&error.status!==400&&error.status!==401)throw error
        }
      }
      report.push({id:item.id,handle:item.handle,did:item.did,
        document:Boolean(currentDoc(home,item)),account:Boolean(row),profile:Boolean(profile)})
    }
    return {prepared:true,space:home.space,accounts:report}
  }finally{accounts.close()}
}

/** Remove exactly the ten fictional identities. Nothing else is touched. */
export async function remove(home,{client=createClient(home.localPds)}={}){
  const accounts=openAccounts(home)
  try{
    const state=loadState(home)
    if(!state)return {removed:[],deactivated:[],note:'No fictional examples are prepared on this home.'}
    const authority=await authoritySession(home,client)
    const removed=[]
    const deactivated=[]
    for(const item of state.accounts){
      requireExample(home,item.did)
      const row=accounts.row(item)
      // A rerun after a partial removal finds an account that no longer signs in.
      const account=row?await memberSession(client,item).catch(error=>{
        if(error.status===400||error.status===401)return null
        throw error
      }):null
      if(account){
        for(const [collection,rkey] of [[LISTING,listingKey(item.id)],[PROFILE,'self']]){
          try{
            await client.json('com.atproto.space.deleteRecord',{method:'POST',token:account.accessJwt,
              body:{space:home.space,repo:item.did,collection,rkey}})
          }catch(error){if(!absent(error))throw error}
        }
      }
      try{
        await client.json('com.atproto.memberspace.removeMembers',{method:'POST',token:authority.accessJwt,
          body:{space:home.space,dids:[item.did]}})
      }catch(error){if(!absent(error))throw error}
      if(row){
        try{
          await client.json('com.atproto.admin.deleteAccount',{method:'POST',admin:home.adminPassword,
            body:{did:item.did}})
          removed.push(item.handle)
        }catch(error){
          if(error.status!==404&&error.code!=='MethodNotImplemented')throw error
          if(!account)fail(`Cannot remove the account of fictional example ${item.id}`)
          await client.json('com.atproto.server.deactivateAccount',{method:'POST',token:account.accessJwt,body:{}})
          deactivated.push(item.handle)
        }
      }else removed.push(item.handle)
      fs.rmSync(path.dirname(docPath(home,item.id)),{recursive:true,force:true})
    }
    // A deactivated account still holds its handle, so keep the state that lets a
    // later run finish the job once this PDS can delete an account.
    if(!deactivated.length)fs.rmSync(home.statePath,{force:true})
    return {removed,deactivated}
  }finally{accounts.close()}
}

const USAGE=`Load, report or remove this ODP home's ten fictional example identities.

Usage: sudo node examples.mjs load
       sudo node examples.mjs status
       sudo node examples.mjs remove --confirm-remove-examples
       sudo node examples.mjs rebase     (once, after the home moved to a new Spaces release on the same hostname)

load    Prepares demo-01 ... demo-10 as operator-owned did:web identities on this
        home, creates their accounts, admits them to the canonical dating Space,
        writes ten fictional profiles and listings with PNG images and one MP4,
        and verifies every record and blob through a Space credential.
        It makes no public PLC write and repeats without writing duplicates.
status  Reports which of the ten exist. It writes nothing.
rebase  Keeps the ten identities (keys, passwords, handles) but rewrites their saved state for this home's
        Space address and fixture pack and puts each published document back to its first form, so that
        "load" can create their accounts on the new PDS. Keeps the old state as state.json.before-rebase.
remove  Deletes the records, membership, accounts and documents of exactly those
        ten identities and leaves every other account and record untouched.`

export async function main(argv){
  const [command,...rest]=argv
  if(!command||command==='--help'||command==='-h'){console.log(USAGE);return 0}
  if(!['load','status','remove','rebase'].includes(command)||
     (command!=='remove'&&rest.length)||
     (command==='remove'&&(rest.length!==1||rest[0]!=='--confirm-remove-examples'))){
    console.error(USAGE)
    return 2
  }
  const home=loadHome({configDir:process.env.ODP_EXAMPLES_CONFIG_DIR,
    dataDir:process.env.ODP_EXAMPLES_DATA_DIR,fixtureDir:process.env.ODP_EXAMPLES_FIXTURE_DIR})
  if(command==='rebase'){
    const result=rebaseState(home)
    console.log(`Rebased the saved state of ${result.accounts} example identities for ${home.space}; the old state is in ${result.backup}.`)
    return 0
  }
  if(command==='status'){
    const result=await status(home)
    if(!result.prepared){console.log(`No fictional examples are prepared for ${result.space}.`);return 0}
    for(const item of result.accounts){
      console.log(`${item.handle}: document ${item.document?'published':'absent'}, `+
        `account ${item.account?'present':'absent'}, profile ${item.profile?'present':'absent'}`)
    }
    return 0
  }
  if(command==='remove'){
    const result=await remove(home)
    if(result.note){console.log(result.note);return 0}
    console.log(`Removed ${result.removed.length} fictional example identities from ${home.space}.`)
    if(result.deactivated.length)
      console.log(`This PDS has no account deletion endpoint, so ${result.deactivated.length} `+
        'example accounts were emptied and deactivated instead. They still hold their handles; '+
        'run this command again once those accounts can be deleted.')
    return 0
  }
  const result=await load(home)
  console.log(`Ten fictional example identities are live in ${result.space}: `+
    `${result.created.length} new accounts, ${result.admitted.length} new members, `+
    `${result.written} new records, ${result.blobs} blobs read back through a Space credential.`)
  console.log(`No public PLC write was made; every example is a did:web identity under ${home.host}.`)
  return 0
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{process.exitCode=await main(process.argv.slice(2))}
  catch(error){
    console.error(`examples: ${error instanceof ExampleError?error.message:error}`)
    process.exitCode=1
  }
}
