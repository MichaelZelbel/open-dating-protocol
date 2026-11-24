// An address whose path has broken percent-encoding (a `%` not followed by two hex digits, or a
// byte sequence that is not valid UTF-8) cannot be decoded: the server answers it with a bare 400
// and the router would throw while reading parameters. Both are swapped for this path, which no
// route matches, so the site's own not-found page (status 404) is shown instead. The path is fixed
// text, so nothing from the address is ever drawn.
export const BAD_ADDRESS_PATH = "/not-found-bad-address";

// The decoded text is returned, not thrown away: the build treats a bare decodeURIComponent call
// as having no effect and removes it, and the check would then pass every address.
function decodeOrNull(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

export function hasBrokenEncoding(pathname: string): boolean {
  return decodeOrNull(pathname) === null;
}

/** The request with a broken-encoded path replaced by the unmatched path; otherwise unchanged. */
export function withSafeAddress(request: Request): Request {
  const raw = request.url;
  const start = raw.indexOf("://");
  const pathStart = start < 0 ? 0 : raw.indexOf("/", start + 3);
  if (pathStart < 0) return request;
  const end = raw.slice(pathStart).search(/[?#]/);
  const path = end < 0 ? raw.slice(pathStart) : raw.slice(pathStart, pathStart + end);
  if (!hasBrokenEncoding(path)) return request;
  return new Request(raw.slice(0, pathStart) + BAD_ADDRESS_PATH, request);
}
