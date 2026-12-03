#!/usr/bin/env node
// Reads the app-managed accounts of a Cherishly-style app and writes their login password and recovery key to ONE file
// (mode 600), for `move-home.mjs prepare --managed`. READ-ONLY: it runs a single SELECT and writes nothing to the database.
// The credentials are sealed in the table's encrypted_secret column with AES-GCM; the key lives in the app's secrets.
//
//   SUPABASE_ACCESS_TOKEN=... ODP_MANAGED_ENCRYPTION_KEY=... node managed-credentials.mjs --project-ref REF --out FILE
//
// Prints each account's DID, handle, home and the last 8 characters of its recovery did:key, never a secret.
import fs from 'node:fs'
import { webcrypto as crypto } from 'node:crypto'
import { parseArgs } from 'node:util'
import { P256Keypair } from '@atproto/crypto'

const { values } = parseArgs({ options: { 'project-ref': { type: 'string' }, out: { type: 'string' }, 'token-env': { type: 'string' } } })
const ref = values['project-ref']
const out = values.out
if (!ref || !out) { console.error('Usage: node managed-credentials.mjs --project-ref REF --out FILE'); process.exit(2) }
const token = process.env[values['token-env'] ?? 'SUPABASE_ACCESS_TOKEN']
const keyBase64 = process.env.ODP_MANAGED_ENCRYPTION_KEY
if (!token || !keyBase64) { console.error('Set SUPABASE_ACCESS_TOKEN (or --token-env NAME) and ODP_MANAGED_ENCRYPTION_KEY'); process.exit(2) }
const bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0))

const response = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
  method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify({ query: 'select did, handle, home, encrypted_secret from public.odp_managed_accounts where did is not null order by created_at' }),
})
if (!response.ok) { console.error(`The database answered HTTP ${response.status}`); process.exit(1) }
const rows = await response.json()
const raw = bytes(keyBase64)
if (raw.length !== 32) { console.error('The encryption key must be 32 bytes, base64'); process.exit(1) }
const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt'])
const result = {}
for (const row of rows) {
  const [nonce, sealed] = row.encrypted_secret.split('.')
  const secret = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(nonce) }, key, bytes(sealed))))
  const privateKey = bytes(secret.recoveryKey)
  if ((await P256Keypair.import(privateKey)).did() !== secret.recoveryDid) throw new Error(`The recovery key of ${row.did} does not match its recorded did:key`)
  result[row.did] = { handle: row.handle, home: row.home, password: secret.password, recoveryKeyHex: Buffer.from(privateKey).toString('hex'), recoveryDid: secret.recoveryDid }
  console.log(`${row.did} ${row.handle} home=${row.home} recovery key ...${secret.recoveryDid.slice(-8)} ok`)
}
fs.writeFileSync(out, JSON.stringify(result), { mode: 0o600 })
console.log(`${rows.length} account(s) written to ${out}`)
