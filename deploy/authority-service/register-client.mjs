import { DatabaseSync } from 'node:sqlite'
import { randomBytes, createHash } from 'node:crypto'
import fs from 'node:fs'
if(process.argv.length!==5)throw Error('Usage: node register-client.mjs <client-id> <database-path> <token-path>')
const [, , clientId, dbPath, tokenPath]=process.argv
if(!/^[a-z][a-z0-9-]{1,40}$/.test(clientId))throw Error('Invalid client id')
const db=new DatabaseSync(dbPath)
const existing=db.prepare('SELECT id FROM feed_clients WHERE id=?').get(clientId)
if(existing)throw Error('Client already registered; rotation requires explicit procedure')
const token='odp_'+randomBytes(32).toString('base64url')
fs.writeFileSync(tokenPath,token,{mode:0o600,flag:'wx'})
const hash=createHash('sha256').update(token).digest('hex')
db.prepare('INSERT INTO feed_clients (id,token_hash) VALUES (?,?)').run(clientId,hash)
console.log(`Registered ${clientId}; token written to restricted file`)
