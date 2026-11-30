import os
from pathlib import Path
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]


class StandbyProxyTests(unittest.TestCase):
    def test_destroyed_home_first_response_on_both_ingresses(self):
        with tempfile.TemporaryDirectory(dir=ROOT) as tls:
            key = Path(tls) / 'key.pem'
            cert = Path(tls) / 'cert.pem'
            subprocess.run(
                ['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                 '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
                 '-keyout', key, '-out', cert],
                check=True, capture_output=True, timeout=10,
            )
            subprocess.run(['node', '--input-type=module', '-e', r"""
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { forward, markHostDestroyed } from './demo/standby-proxy.mjs'

const host = '127.0.0.1'
const healthPath = '/xrpc/_health'
const expectedBody = { error: 'LabProxyError', message: 'connection refused (home destroyed)' }
const [key, cert] = process.argv.slice(1).map(file => readFileSync(file))
const servers = []

async function listen(server, scheme = 'http') {
  servers.push(server)
  await once(server.listen(0, host), 'listening')
  return `${scheme}://${host}:${server.address().port}`
}

async function checkOutage(origin) {
  const signal = AbortSignal.timeout(3000)
  const response = await fetch(origin + healthPath, { signal, redirect: 'error' })
  assert.equal(response.status, 502, `${origin} status`)
  assert.deepEqual(await response.json(), expectedBody, `${origin} body`)
}

try {
  const upstream = createServer((req, res) => res.writeHead(200).end())
  await listen(upstream)
  const port = upstream.address().port
  await new Promise(resolve => upstream.close(resolve))
  markHostDestroyed(host)

  for (const [scheme, configure] of [
    ['https', handler => createHttpsServer({ key, cert }, handler)],
    ['http', createServer],
  ]) {
    let requests = 0
    const origin = await listen(configure((req, res) => {
      requests += 1
      return forward(req, res, host, port)
    }), scheme)
    await checkOutage(origin)
    assert.equal(requests, 1, origin)
    console.log(`${scheme} ingress returned the exact destroyed-home 502 on its first request`)
  }

  await Promise.all([
    ['timeout before headers', () => {}, { name: 'TimeoutError' }],
    ['timeout during body read', res => {
      res.writeHead(502, { 'Content-Type': 'application/json' })
      res.write('{"error":')
    }, { name: 'TimeoutError' }],
    ['wrong status', res => res.writeHead(503).end(JSON.stringify(expectedBody)), /status/],
    ['wrong body', res => res.writeHead(502).end('{}'), /body/],
  ].map(async ([label, respond, error]) => {
    let requests = 0
    const origin = await listen(createServer((req, res) => {
      requests += 1
      respond(res)
    }))
    await assert.rejects(checkOutage(origin), error, label)
    assert.equal(requests, 1, label)
    console.log(`${label} rejected on the first request`)
  }))
} finally {
  for (const server of servers) {
    server.close()
    server.closeAllConnections()
  }
}
""", key, cert], cwd=ROOT, check=True, timeout=12, env={
                **os.environ, 'NODE_EXTRA_CA_CERTS': str(cert),
            })

    def test_admission_write_stall_outlives_proxy_socket(self):
        subprocess.run(['node', '--input-type=module', '-e', r"""
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { forward } from './demo/standby-proxy.mjs'

const host = '127.0.0.1'
const invitePath = '/xrpc/com.atproto.server.createInviteCode'
const upstreamRequests = []
const upstream = createServer(async (req, res) => {
  for await (const chunk of req) { /* drain the request */ }
  upstreamRequests.push(req.url)
  res.writeHead(200, { Connection: 'keep-alive', 'Keep-Alive': 'timeout=90' })
  res.end(req.url === invitePath ? 'invite-created' : 'upstream-ready')
})
await once(upstream.listen(0, host), 'listening')
const upstreamOrigin = `http://${host}:${upstream.address().port}`

// Scale the listener's idle budget down while keeping the incompatible upstream hint.
const proxy = createServer({ keepAliveTimeout: 1000, keepAliveTimeoutBuffer: 0 },
  (req, res) => forward(req, res, host, upstream.address().port))
let client
try {
  await once(proxy.listen(0, host), 'listening')
  const port = proxy.address().port
  const accepted = once(proxy, 'connection')
  client = connect(port, host)
  await once(client, 'connect')
  const [peer] = await accepted
  assert.equal(peer.remotePort, client.localPort)
  const timedOut = once(peer, 'timeout')
  const closed = once(client, 'end')

  const payload = '{"useCount":1}'
  const wire = `POST ${invitePath} HTTP/1.1\r\nHost: ${host}\r\nConnection: keep-alive\r\n`
    + `Content-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`
  client.write(wire)
  let warmup = ''
  while (!warmup.includes('invite-created')) {
    const [chunk] = await once(client, 'data')
    warmup += chunk.toString('latin1')
  }
  assert.match(warmup, /^HTTP\/1\.1 200 /)
  const hint = warmup.match(/^Keep-Alive: timeout=(\d+)/im)
  assert.ok(hint, warmup)
  const advertisedSeconds = Number(hint[1])

  // A client with a two-second write budget reuses only sockets advertised to
  // survive that window. Cork the reused POST to make the write stall deterministic.
  const reuse = advertisedSeconds > 2
  if (reuse) {
    client.cork()
    client.write(wire)
  }
  await timedOut
  await closed
  console.log(`proxy idle timeout closed peer ${peer.remotePort} (advertised ${advertisedSeconds}s, admission reuse=${reuse})`)
  assert.deepEqual(upstreamRequests, [invitePath])
  const health = await fetch(`${upstreamOrigin}/health`)
  assert.equal(health.status, 200)
  assert.equal(await health.text(), 'upstream-ready')
  console.log('upstream stayed available after the proxy closed the socket')
  assert.ok(!reuse, 'proxy closed the reused admission connection before its stalled POST reached upstream')

  const invite = await fetch(`http://${host}:${port}${invitePath}`, { method: 'POST', body: payload })
  assert.equal(invite.status, 200)
  assert.equal(await invite.text(), 'invite-created')
  assert.deepEqual(upstreamRequests, [invitePath, '/health', invitePath])
  console.log('admission on a fresh proxy socket reached the same upstream')
} finally {
  client?.destroy()
  proxy.close()
  proxy.closeAllConnections()
  upstream.close()
  upstream.closeAllConnections()
}
"""], cwd=ROOT, check=True, timeout=15)

    def test_chunked_invite_post_filters_connection_headers(self):
        subprocess.run(['node', '--input-type=module', '-e', r"""
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { forward } from './demo/standby-proxy.mjs'

const host = '127.0.0.1'
const path = '/xrpc/com.atproto.server.createInviteCode'
const chunks = ['{"useCount":', '1}']
const body = chunks.join('')
const upstream = createServer(async (req, res) => {
  const parts = []
  for await (const part of req) parts.push(part)
  res.writeHead(200, {
    'Keep-Alive': 'timeout=90', 'Content-Type': 'application/json',
    Connection: ' X-ReSpOnSe-Hop\t, \xA0X-Response-Control, invalid option', 'X-Response-Hop': 'private', 'X-Response-Control': 'preserved',
  })
  res.end(JSON.stringify({
    method: req.method,
    path: req.url,
    body: Buffer.concat(parts).toString(),
    control: req.headers['x-request-control'],
    hop: req.headers['x-request-hop'],
  }))
})
await once(upstream.listen(0, host), 'listening')
const proxy = createServer({ keepAliveTimeout: 5000 }, (req, res) =>
  forward(req, res, host, upstream.address().port))
try {
  await once(proxy.listen(0, host), 'listening')
  const req = request(`http://${host}:${proxy.address().port}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked',
      Connection: 'keep-alive, X-ReQuEsT-Hop\t, \xA0X-Request-Control, invalid option', 'X-Request-Hop': 'private', 'X-Request-Control': 'preserved',
    },
  })
  const received = once(req, 'response')
  for (const chunk of chunks) req.write(chunk)
  req.end()
  const [response] = await received
  const parts = []
  for await (const part of response) parts.push(part)
  assert.equal(response.statusCode, 200, Buffer.concat(parts).toString())
  assert.deepEqual(JSON.parse(Buffer.concat(parts)), { method: 'POST', path, body, control: 'preserved' })
  assert.equal(response.headers['x-response-hop'], undefined)
  assert.equal(response.headers['x-response-control'], 'preserved')
  assert.equal(response.headers['keep-alive'], 'timeout=5')
} finally {
  proxy.close()
  upstream.close()
}
"""], cwd=ROOT, check=True, timeout=15)


if __name__ == '__main__':
    unittest.main()
