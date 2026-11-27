// Runs inside a PDS image (see tests/test_patched_pds.py). Imports the image's own ClientAttestationVerifier,
// answers its client-metadata fetches from memory, and prints one JSON object of outcomes.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const pdsFile = execFileSync('find', ['/app/services/pds/node_modules/.pnpm', '-path', '*@atproto/pds/dist/client-attestation-verifier.js'], { encoding: 'utf8' }).trim()
const requireFromPds = createRequire(pdsFile)
const load = (name) => import(pathToFileURL(requireFromPds.resolve(name)).href)
const { ClientAttestationVerifier } = await import(pathToFileURL(pdsFile).href)
const { SignJWT, generateKeyPair, exportJWK } = await load('jose')
const { CLIENT_ATTESTATION_TYP } = await load('@atproto/space')

const audience = 'did:web:home.test'
const { publicKey, privateKey } = await generateKeyPair('ES256')
const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' }

const apps = new Map()
const register = (id) => apps.set(id, { client_id: id, redirect_uris: [`${id}/cb`], token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_signing_alg: 'ES256', jwks: { keys: [jwk] } })
const safeFetch = async (request) => {
  const metadata = apps.get(request.url)
  return metadata ? Response.json(metadata) : new Response('gone', { status: 404 })
}
const verifier = () => new ClientAttestationVerifier(safeFetch, { uniqueSpaceToken: async () => true })
const attest = (id) => new SignJWT({ jti: crypto.randomUUID() })
  .setProtectedHeader({ alg: 'ES256', typ: CLIENT_ATTESTATION_TYP, kid: 'k1' })
  .setIssuer(id).setSubject(id).setAudience(audience).setExpirationTime('5m').sign(privateKey)
const outcome = async (v, id) => v.verify(await attest(id), audience).then(() => 'accepted', (error) => error.error ?? String(error))

const [listed, removed, neverRead] = ['https://listed.test/client-metadata.json', 'https://removed.test/client-metadata.json', 'https://never-read.test/client-metadata.json']
register(listed)
register(removed)
const live = verifier()
const result = { listedFirst: await outcome(live, listed), removedFirst: await outcome(live, removed) }
apps.delete(removed)
Object.assign(result, {
  removedAfter: await outcome(live, removed),
  neverReadRemoved: await outcome(live, neverRead),
  listedAfter: await outcome(live, listed),
})
const restarted = verifier()
Object.assign(result, { removedAfterRestart: await outcome(restarted, removed), listedAfterRestart: await outcome(restarted, listed) })
console.log(JSON.stringify(result))
