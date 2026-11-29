export function proxyRequestHeaders(requestHeaders) {
  const headers = new Headers(requestHeaders)
  for (const name of ['host', 'connection', 'transfer-encoding', 'content-length', 'accept-encoding'])
    headers.delete(name)
  return headers
}

export function proxyResponseHeaders(upstreamHeaders) {
  const headers = new Headers(upstreamHeaders)
  for (const name of ['connection', 'keep-alive', 'transfer-encoding', 'content-length', 'content-encoding'])
    headers.delete(name)
  return Object.fromEntries(headers)
}
