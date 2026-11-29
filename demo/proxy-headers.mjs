function withoutConnectionHeaders(input) {
  const headers = new Headers(input)
  for (const option of (headers.get('connection') ?? '').split(',')) {
    const name = option.trim()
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

export function proxyResponseHeaders(upstreamHeaders, { stripKeepAlive = true } = {}) {
  const headers = withoutConnectionHeaders(upstreamHeaders)
  for (const name of ['transfer-encoding', 'content-length', 'content-encoding'])
    headers.delete(name)
  if (stripKeepAlive) headers.delete('keep-alive')
  return Object.fromEntries(headers)
}
