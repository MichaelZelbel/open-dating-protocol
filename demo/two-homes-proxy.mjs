export async function forward(request, response, target, port) {
  try {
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
      signal: AbortSignal.timeout(10_000),
    })
    const outputHeaders = new Headers(upstream.headers)
    for (const name of ['connection', 'keep-alive', 'transfer-encoding', 'content-length', 'content-encoding'])
      outputHeaders.delete(name)
    response.writeHead(upstream.status, Object.fromEntries(outputHeaders))
    response.end(Buffer.from(await upstream.arrayBuffer()))
  } catch (error) {
    if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'DemoProxyError', message: error.cause?.message ?? error.message }))
  }
}
