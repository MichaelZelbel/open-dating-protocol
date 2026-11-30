function withoutConnectionHeaders(input) {
  const headers = new Headers(input)
  for (const option of (headers.get('connection') ?? '').split(',')) {
    const name = option.replace(/^[ \t]+|[ \t]+$/g, '')
    if (/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) headers.delete(name)
  }
  headers.delete('connection')
  return headers
}

export function proxyRequestHeaders(requestHeaders) {
  const headers = withoutConnectionHeaders(requestHeaders)
  for (const name of ['host', 'transfer-encoding', 'content-length', 'accept-encoding'])
    headers.delete(name)
  return headers
}

export async function writeProxyResponse(upstream, response) {
  // A failed body read must still let the caller send a 502.
  const body = Buffer.from(await upstream.arrayBuffer())
  const headers = withoutConnectionHeaders(upstream.headers)
  for (const name of ['keep-alive', 'transfer-encoding', 'content-length', 'content-encoding'])
    headers.delete(name)
  response.writeHead(upstream.status, Object.fromEntries(headers))
  response.end(body)
}
