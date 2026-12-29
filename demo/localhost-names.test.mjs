import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import './localhost-names.mjs'

test('a name under .localhost leads to this machine, whatever the operating system knows', async (t) => {
  const server = http.createServer((request, response) => response.end(request.headers.host)).listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(() => server.close())
  const { port } = server.address()
  const response = await fetch(`http://api.a-name-nobody-knows.localhost:${port}/`)
  assert.equal(await response.text(), `api.a-name-nobody-knows.localhost:${port}`)
})

test('every other name is asked for as before', async () => {
  await assert.rejects(() => fetch('http://a-name-nobody-knows.invalid/'), (error) => /ENOTFOUND|EAI_AGAIN/.test(error.cause?.code))
})
