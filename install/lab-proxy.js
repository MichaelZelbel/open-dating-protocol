// Narrow local test bridge: forward only to the PDS on Docker's internal network.
// This is not a general outbound HTTP proxy.
const http = require('node:http')

http.createServer((request, response) => {
  const upstream = http.request({
    hostname: process.env.ODP_LAB_UPSTREAM || 'odp-spaces-alpha-safe-pds',
    port: 3000,
    path: request.url,
    method: request.method,
    headers: request.headers,
  }, (reply) => {
    response.writeHead(reply.statusCode || 502, reply.headers)
    reply.pipe(response)
  })
  upstream.on('error', () => {
    if (!response.headersSent) response.writeHead(502)
    response.end('Local test PDS is unavailable')
  })
  request.pipe(upstream)
}).listen(3001, '0.0.0.0')
