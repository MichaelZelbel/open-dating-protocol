import { proxyResponseHeaders } from './proxy-response-headers.mjs'

// After home A is destroyed its name answers at once, like a refused connection. Without
// this the lab's four-thread DNS pool fills with lookups of the vanished container name.
const deadHosts = new Set()
export function markHostDestroyed(target) {
  deadHosts.add(target)
}

export async function forward(request, response, target, port) {
  try {
    if (deadHosts.has(target)) throw new Error('connection refused (home destroyed)')
    const headers = new Headers(request.headers)
    for (const name of ['host', 'connection', 'transfer-encoding', 'content-length', 'accept-encoding'])
      headers.delete(name)
    let body
    if (!['GET', 'HEAD'].includes(request.method)) {
      const parts = []
      for await (const part of request) parts.push(part)
      body = Buffer.concat(parts)
    }
    const upstream = await fetch(`http://${target}:${port}${request.url}`, {
      method: request.method, headers, body, redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
    })
    response.writeHead(upstream.status, proxyResponseHeaders(upstream.headers))
    response.end(Buffer.from(await upstream.arrayBuffer()))
  } catch (error) {
    if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'LabProxyError', message: error.cause?.message ?? error.message }))
  }
}
