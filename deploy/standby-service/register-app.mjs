import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { openStore } from './store.mjs'

// Registers one dating app with the standby service and writes its bearer token to a
// restricted file. The app must also be registered with the home's accounts service.
if (process.argv.length !== 5) throw Error('Usage: node register-app.mjs <app-id> <standby-data-dir> <token-path>')
const [, , appId, dataDir, tokenPath] = process.argv
if (!/^[a-z][a-z0-9-]{1,40}$/.test(appId)) throw Error('Invalid app id')
const store = openStore(dataDir)
if (store.db.prepare('SELECT id FROM apps WHERE id=?').get(appId)) throw Error('App already registered; rotation requires an explicit procedure')
const token = `odps_${randomBytes(32).toString('base64url')}`
fs.writeFileSync(tokenPath, token, { mode: 0o600, flag: 'wx' })
store.db.prepare('INSERT INTO apps (id,token_hash) VALUES (?,?)').run(appId, createHash('sha256').update(token).digest('hex'))
console.log(`Registered ${appId}; token written to restricted file`)
