// The kept chat lab's one https edge: every name a browser or a service uses (https://cherry-seed.odp.test, the apps' API names, the
// home's two names, the mail page, the start page) leads here on the normal https port. It presents the lab certificate and
// passes each request on by its Host name, unchanged, so a home and the apps fetch each other's documents by the same names the
// browser uses. The edge keeps nothing; its one extra is the apps' once-a-minute job (below).
//   EDGE_ROUTES  JSON: { "<host>": { "to": "<name>:<port>", "tls": true|false } | { "static": "<directory>" } }
//   EDGE_JOBS    JSON: [ { "to": "<name>:<port>", "anon": "<key>", "key": "<the app's chat copies key>" } ]  (see the end of the file)
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'

const routes = JSON.parse(process.env.EDGE_ROUTES ?? '{}')
const tls = { key: fs.readFileSync('/tls/key.pem'), cert: fs.readFileSync('/tls/cert.pem') }
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' }
const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection'])

function serveStatic(directory, request, response) {
  const wanted = decodeURIComponent(new URL(request.url, 'https://x').pathname)
  const file = path.join(directory, path.normalize(wanted === '/' ? '/index.html' : wanted))
  if (!file.startsWith(directory) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return response.writeHead(404, { 'content-type': 'text/plain' }).end('Not here yet.')
  response.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' })
  fs.createReadStream(file).pipe(response)
}

https.createServer(tls, (request, response) => {
  const host = String(request.headers.host ?? '').toLowerCase().replace(/:\d+$/, '')
  const route = routes[host]
  if (!route) return response.writeHead(404, { 'content-type': 'text/plain' }).end(`No such name here: ${host}`)
  if (route.static) return serveStatic(route.static, request, response)
  const [name, port] = route.to.split(':')
  const headers = Object.fromEntries(Object.entries(request.headers).filter(([key]) => !HOP.has(key)))
  headers['x-forwarded-proto'] = 'https'
  const upstream = (route.tls ? https : http).request({ host: name, port: Number(port), path: request.url, method: request.method, headers,
    ...(route.tls ? { rejectUnauthorized: false, servername: host } : {}), timeout: 60_000 }, answer => {
    const out = Object.fromEntries(Object.entries(answer.headers).filter(([key]) => !HOP.has(key)))
    response.writeHead(answer.statusCode, out)
    answer.pipe(response)
  })
  upstream.on('timeout', () => upstream.destroy(new Error('no answer in time')))
  upstream.on('error', error => {
    if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'EdgeError', message: error.message, name: host }))
  })
  request.pipe(upstream)
}).listen(443, '0.0.0.0')
console.log('edge ready for', Object.keys(routes).join(', '))

// The apps' once-a-minute job. A real app's database calls its server's "copy-chats" operation every minute with a shared key: that
// writes the chat copies and reads the earlier chats of accounts the app made (claim_chat_reading). The kept lab has no database
// scheduler, so the edge, which lives as long as the lab and restarts with it, makes the same call for every app.
const jobs = JSON.parse(process.env.EDGE_JOBS ?? '[]')
async function runJobs() {
  for (const job of jobs) {
    const [name, port] = job.to.split(':')
    await new Promise(resolve => {
      const call = http.request({ host: name, port: Number(port), path: '/functions/v1/odp-managed', method: 'POST', timeout: 30_000,
        headers: { 'content-type': 'application/json', apikey: job.anon, authorization: `Bearer ${job.key}` } }, answer => { answer.resume(); answer.on('end', resolve) })
      call.on('timeout', () => call.destroy())
      call.on('error', resolve)
      call.end(JSON.stringify({ operation: 'copy-chats' }))
    })
  }
}
if (jobs.length) setInterval(() => { runJobs().catch(() => {}) }, 60_000)
