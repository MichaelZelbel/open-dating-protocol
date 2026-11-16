import { DatabaseSync } from 'node:sqlite'
import { createHash, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
if(process.argv.length!==5)throw Error('Usage: node register-existing-client.mjs <client-id> <database-path> <token-path>')
const [, , clientId, dbPath, tokenPath]=process.argv
if(!/^[a-z][a-z0-9-]{1,40}$/.test(clientId))throw Error('Invalid client id')
const token=fs.readFileSync(tokenPath,'utf8').trim()
if(!/^odp_[A-Za-z0-9_-]{40,}$/.test(token))throw Error('Invalid client token')
const db=new DatabaseSync(dbPath)
db.exec('CREATE TABLE IF NOT EXISTS feed_clients (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL)')
const hash=createHash('sha256').update(token).digest('hex')
const existing=db.prepare('SELECT token_hash FROM feed_clients WHERE id=?').get(clientId)
if(existing){
  if(!timingSafeEqual(Buffer.from(existing.token_hash),Buffer.from(hash)))throw Error('Registered client token differs')
}else db.prepare('INSERT INTO feed_clients (id,token_hash) VALUES (?,?)').run(clientId,hash)
console.log(`Verified ${clientId} feed client registration`)
