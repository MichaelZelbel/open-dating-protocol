import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { P256Keypair, Secp256k1Keypair } from '@atproto/crypto'
import { checkIntimateAccess, intimateAccessMethod, intimateAccessReplayStore,
  intimateManager, intimateSpaceOwner, verifyIntimateAccessToken } from './intimate-access.mjs'

const ownerDid = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const readerDid = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'
const origin = 'https://accounts.example.net'
const manager = intimateManager(origin)
const space = `at://${ownerDid}/space/com.opendatingprotocol.intimateSpace/intimate-`
const currentSpace = space + 'f'.repeat(32)
const oldSpace = space + '0'.repeat(32)
const knownClient = origin + '/v1/apps/cherishly/client-metadata.json'
const b64 = data => Buffer.from(JSON.stringify(data)).toString('base64url')
const now = () => Math.floor(Date.now() / 1000)

async function serviceToken(key, overrides = {}) {
  const issued = now()
  const header = b64({ typ: 'JWT', alg: key.jwtAlg })
  const payload = b64({ iss: ownerDid, aud: manager.ref, lxm: intimateAccessMethod,
    iat: issued, exp: issued + 60, jti: randomUUID(), ...overrides })
  const message = `${header}.${payload}`
  return `Bearer ${message}.${Buffer.from(await key.sign(Buffer.from(message))).toString('base64url')}`
}

function request(parameters) {
  const url = new URL(origin + '/xrpc/' + intimateAccessMethod)
  url.search = new URLSearchParams(parameters).toString()
  return url
}

test('the owner URI and public managing service identify a single private revision', () => {
  assert.equal(intimateSpaceOwner(currentSpace), ownerDid)
  assert.equal(intimateSpaceOwner(space), undefined)
  assert.equal(intimateSpaceOwner(currentSpace + '/com.opendatingprotocol.intimateProfile/self'), undefined)
  assert.equal(manager.ref, 'did:web:accounts.example.net#odp-intimate')
  assert.equal(manager.document.service[0].serviceEndpoint, origin)
  assert.throws(() => intimateManager('http://accounts.example.net'))
  const lab = intimateManager('https://accounts.lab.localhost:9443')
  assert.equal(lab.ref, 'did:web:accounts.lab.localhost%3A9443#odp-intimate')
  assert.equal(lab.document.service[0].serviceEndpoint, 'https://accounts.lab.localhost:9443')
})

test('actual AT keys can sign a fresh proof only for their own Space and this service', async () => {
  for (const keys of [P256Keypair, Secp256k1Keypair]) {
    const key = await keys.create()
    const resolve = async () => key.did()
    const verify = async (overrides = {}) =>
      verifyIntimateAccessToken(await serviceToken(key, overrides), ownerDid, manager, resolve)
    assert.equal((await verify()).iss, ownerDid)
    await assert.rejects(verify({iss:readerDid}), /authentication failed/)
    await assert.rejects(verify({aud:manager.document.id}), /authentication failed/)
    await assert.rejects(verify({lxm:'com.atproto.space.getRecord'}), /authentication failed/)
    await assert.rejects(verify({iat:now()-60,exp:now()-1}), /authentication failed/)
    await assert.rejects(verify({exp:now()+600}), /authentication failed/)
    const other = await keys.create()
    await assert.rejects(
      verifyIntimateAccessToken(await serviceToken(other), ownerDid, manager, resolve),
      /authentication failed/,
    )
  }
})

test('native non-owner reads require a current revision, reader proof, and a registered app', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    const claim = intimateAccessReplayStore(db)
    const key = await P256Keypair.create()
    const calls = []
    const decision = async (provisions = {}, token) => checkIntimateAccess({
      url: request({ space: currentSpace, repo: readerDid, clientId: knownClient, ...provisions }),
      auth: token ?? await serviceToken(key), manager, claim,
      signingKey: async () => key.did(),
      appIdForClient: clientId => clientId === knownClient ? 'cherishly' : null,
      checkRead: async params => {
        calls.push(params)
        return params.ownerDid === ownerDid && params.readerDid === readerDid &&
          params.appId === 'cherishly' && params.spaceUri === currentSpace
      },
    })
    assert.deepEqual(await decision({repo:''}),{read:false,write:false})
    assert.deepEqual(await decision({clientId:'https://unregistered.test/app.json'}),{read:false,write:false})
    assert.deepEqual(await decision({repo:ownerDid}),{read:false,write:false})
    assert.equal(calls.length, 0)
    assert.deepEqual(await decision({space:oldSpace}),{read:false,write:false})
    assert.deepEqual(calls.at(-1),{ownerDid,readerDid,appId:'cherishly',spaceUri:oldSpace})
    const proof = await serviceToken(key)
    assert.deepEqual(await decision({}, proof),{read:true,write:false})
    await assert.rejects(decision({}, proof), /already been used/)
    await assert.rejects(decision({}, 'Bearer unrelated'), /authentication failed/)
  } finally {
    db.close()
  }
})
