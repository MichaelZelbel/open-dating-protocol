from pathlib import Path
import subprocess
import unittest


ROOT = Path(__file__).resolve().parents[1]


class StandbyProxyTests(unittest.TestCase):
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
