export function proxyResponseHeaders(upstreamHeaders) {
  const headers = new Headers(upstreamHeaders)
  for (const name of ['connection', 'keep-alive', 'transfer-encoding', 'content-length', 'content-encoding'])
    headers.delete(name)
  return Object.fromEntries(headers)
}
