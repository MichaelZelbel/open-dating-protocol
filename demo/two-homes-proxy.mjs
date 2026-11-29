import { proxyRequestHeaders, proxyResponseHeaders } from './proxy-headers.mjs'

export async function forward(request, response, target, port) {
  try {
    const headers = proxyRequestHeaders(request.headers)
    let body
    if (!['GET', 'HEAD'].includes(request.method)) {
      const parts = []
      for await (const part of request) parts.push(part)
      body = Buffer.concat(parts)
    }
    const upstream = await fetch(`http://${target}:${port}${request.url}`, {
      method: request.method, headers, body, redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    })
    response.writeHead(upstream.status, proxyResponseHeaders(upstream.headers))
    response.end(Buffer.from(await upstream.arrayBuffer()))
  } catch (error) {
    if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'DemoProxyError', message: error.cause?.message ?? error.message }))
  }
}
