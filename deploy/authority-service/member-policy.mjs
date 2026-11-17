import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {profileDirectory} from './profile-directory.mjs'

// Local operator command. It is deliberately not exposed by the HTTPS API.
const [action,did,reason]=process.argv.slice(2)
if(!['suspend','allow-readmission'].includes(action)||!/^did:plc:[a-z2-7]{24}$/.test(did)||!reason){
  throw Error('Usage: node member-policy.mjs <suspend|allow-readmission> <did:plc:...> <reason>')
}
const lines=fs.readFileSync(process.env.ODP_ADMISSION_ENV_FILE||'/etc/open-dating-protocol/admission.env','utf8').split(/\r?\n/)
const values=Object.fromEntries(lines.filter(x=>x.includes('=')).map(x=>{const i=x.indexOf('=');return [x.slice(0,i),x.slice(i+1)]}))
const db=new DatabaseSync(values.ODP_ADMISSION_DB||'/var/lib/open-dating-protocol/admission/admission.sqlite')
const directory=profileDirectory(db)
const row=db.prepare('SELECT status FROM memberships WHERE did=?').get(did)
if(!row)throw Error('No admitted member with that DID')
db.exec('CREATE TABLE IF NOT EXISTS member_actions (did TEXT NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL)')
const claim=randomUUID()
db.exec('BEGIN IMMEDIATE')
try{
  db.prepare('INSERT INTO pending_admissions (sub,did,jti_hash,started_at) VALUES (?,?,?,?)')
    .run(`@policy:${did}`,did,claim,Date.now())
  db.exec('COMMIT')
}catch(error){db.exec('ROLLBACK');throw Error('Membership change is already in progress',{cause:error})}
try{
if(action==='allow-readmission'){
  if(row.status!=='suspended')throw Error('Member is not suspended')
  db.prepare("UPDATE memberships SET status='withdrawn' WHERE did=?").run(did)
  db.prepare('INSERT INTO member_actions VALUES (?,?,?,?)').run(did,action,reason,Date.now())
  console.log('Member may request admission again through a trusted adult client')
}else{
  if(row.status==='suspended')throw Error('Member is already suspended')
  const base=values.ODP_PDS_URL||'http://127.0.0.1:31338'
  if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(base))throw Error('PDS endpoint must be loopback')
  const session=await fetch(`${base}/xrpc/com.atproto.server.createSession`,{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({identifier:values.ODP_SPACE_AUTHORITY_HANDLE||'authority.pds.opendatingprotocol.com',
      password:values.ODP_SPACE_AUTHORITY_PASSWORD}),
  })
  if(!session.ok)throw Error(`Authority session HTTP ${session.status}`)
  const {accessJwt}=await session.json()
  const removal=await fetch(`${base}/xrpc/com.atproto.memberspace.removeMembers`,{
    method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${accessJwt}`},
    body:JSON.stringify({space:values.ODP_SPACE_URI,dids:[did]}),
  })
  if(!removal.ok)throw Error(`Membership removal HTTP ${removal.status}`)
  db.exec('BEGIN IMMEDIATE')
  try{
    db.prepare("UPDATE memberships SET status='suspended' WHERE did=?").run(did)
    directory.update(did,[])
    db.prepare('INSERT INTO member_actions VALUES (?,?,?,?)').run(did,action,reason,Date.now())
    db.exec('COMMIT')
  }catch(error){db.exec('ROLLBACK');throw error}
  console.log('Member suspended and removed from the dating Space')
}
}finally{
  db.prepare('DELETE FROM pending_admissions WHERE sub=? AND did=? AND jti_hash=?').run(`@policy:${did}`,did,claim)
}
