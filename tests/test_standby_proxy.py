from pathlib import Path
import subprocess
import unittest


ROOT = Path(__file__).resolve().parents[1]


class StandbyProxyTests(unittest.TestCase):
    def test_invite_post_advertises_the_proxy_keep_alive_timeout(self):
        subprocess.run(['node', '--input-type=module', '-e', """
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { forward } from './demo/standby-proxy.mjs'

const host = '127.0.0.1'
const path = '/xrpc/com.atproto.server.createInviteCode'
const invite = { useCount: 1 }
const upstream = createServer(async (req, res) => {
  const parts = []
  for await (const part of req) parts.push(part)
  res.writeHead(200, { 'Keep-Alive': 'timeout=90', 'Content-Type': 'application/json' })
  res.end(JSON.stringify({
    method: req.method,
    path: req.url,
    body: JSON.parse(Buffer.concat(parts).toString()),
  }))
})
await once(upstream.listen(0, host), 'listening')
const proxy = createServer({ keepAliveTimeout: 5000 }, (req, res) =>
  forward(req, res, host, upstream.address().port))
try {
  await once(proxy.listen(0, host), 'listening')
  const response = await fetch(`http://${host}:${proxy.address().port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(invite),
  })
  assert.deepEqual(await response.json(), { method: 'POST', path, body: invite })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('keep-alive'), 'timeout=5')
} finally {
  proxy.close()
  upstream.close()
}
"""], cwd=ROOT, check=True, timeout=15)


if __name__ == '__main__':
    unittest.main()
