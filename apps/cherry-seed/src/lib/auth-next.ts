// Where a person goes after the link in a confirmation email: a page on this site, such as the
// Together Test result they signed up to keep. The email's template (in the Supabase dashboard)
// puts `?token_hash=...&type=signup` right after the address the sign-up gives it, so that address
// can have no query of its own: the page to go on to travels in its path instead, as
// /auth/confirm/<the path, base64url>.

// control characters, spaces and backslashes: some browsers drop or turn them into a slash
const unsafe = (text: string) =>
  [...text].some((c) => c.charCodeAt(0) <= 0x20 || c.charCodeAt(0) === 0x7f || c === "\\");

/** Only paths on this site are followed, never another site's address. */
export function safeNext(next: string | null | undefined): string | null {
  if (!next || !next.startsWith("/") || next.startsWith("//") || unsafe(next)) return null;
  // The same path written with %-codes (%5C, %09, %2F%2F) must not turn into another site either.
  let decoded: string;
  try {
    decoded = decodeURIComponent(next);
  } catch {
    return null;
  }
  if (decoded.startsWith("//") || unsafe(decoded)) return null;
  // And the browser's own reading has to stay on this site, with a path of its own.
  try {
    const url = new URL(next, "https://x.invalid");
    if (url.origin !== "https://x.invalid" || !/^\/(?!\/)/.test(url.pathname)) return null;
  } catch {
    return null;
  }
  return next;
}

export function nextSegment(next: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(next)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The path a confirmation link carries, or null when it is not one of this site's paths. */
export function nextFromSegment(segment: string): string | null {
  if (!/^[A-Za-z0-9_-]{1,2000}$/.test(segment)) return null;
  try {
    const binary = atob(segment.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return safeNext(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
}

/** The address a confirmation email links back to, carrying `next` when there is one. */
export function confirmAddress(origin: string, next?: string | null): string {
  const target = safeNext(next);
  return target ? `${origin}/auth/confirm/${nextSegment(target)}` : `${origin}/auth/confirm`;
}
