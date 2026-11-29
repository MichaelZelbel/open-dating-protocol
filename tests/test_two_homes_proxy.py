from pathlib import Path
import subprocess
import unittest


ROOT = Path(__file__).resolve().parents[1]


class TwoHomesProxyTests(unittest.TestCase):
    def test_response_advertises_the_proxy_keep_alive_timeout(self):
        subprocess.run(['node', '--input-type=module', '-e', """
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { forward } from './demo/two-homes-proxy.mjs'

const host = '127.0.0.1'
const upstream = createServer((req, res) => {
  res.writeHead(200, { 'Keep-Alive': 'timeout=90', 'Content-Type': 'text/plain' })
  res.end('upstream response')
})
await once(upstream.listen(0, host), 'listening')
const proxy = createServer({ keepAliveTimeout: 5000 }, (req, res) =>
  forward(req, res, host, upstream.address().port))
try {
  await once(proxy.listen(0, host), 'listening')
  const response = await fetch(`http://${host}:${proxy.address().port}`)
  assert.equal(await response.text(), 'upstream response')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'text/plain')
  assert.equal(response.headers.get('keep-alive'), 'timeout=5')
} finally {
  proxy.close()
  upstream.close()
}
"""], cwd=ROOT, check=True, timeout=15)


if __name__ == '__main__':
    unittest.main()
