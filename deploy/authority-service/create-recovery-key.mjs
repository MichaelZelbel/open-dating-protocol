import fs from 'node:fs'
import {Secp256k1Keypair} from '@atproto/crypto'

const target=process.argv[2]
if(process.argv.length!==3||!target?.startsWith('/')){
  throw Error('Usage: node create-recovery-key.mjs /absolute/private/operator-recovery.json')
}
const key=await Secp256k1Keypair.create({exportable:true})
const file=fs.openSync(target,'wx',0o600)
try{
  fs.writeFileSync(file,JSON.stringify({did:key.did(),privateKeyHex:Buffer.from(await key.export()).toString('hex')})+'\n')
}finally{fs.closeSync(file)}
console.log(`Public recovery DID: ${key.did()}`)
console.log('Private recovery key was written only to the requested file; store it in your own encrypted vault.')
