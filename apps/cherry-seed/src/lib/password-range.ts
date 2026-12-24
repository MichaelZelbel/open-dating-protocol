// The breach check behind the password field (src/lib/password.ts): the browser sends only the
// first five characters of the password's SHA-1 hash, and this asks Have I Been Pwned's range list
// for them, with padding, so neither the list nor anyone watching learns which hash was meant.
// Through Cherishly's own server, so the visitor's address never reaches another service. When the
// list cannot be reached the answer is 503 and the form lets the password through (fail open).
export const PREFIX = /^[0-9A-F]{5}$/;

export async function passwordRange(
  prefix: string,
  get: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<Response> {
  const p = prefix.toUpperCase();
  if (!PREFIX.test(p))
    return new Response("Five hexadecimal characters.", {
      status: 400,
      headers: { "cache-control": "no-store" },
    });
  try {
    const r = await get(`https://api.pwnedpasswords.com/range/${p}`, {
      headers: { "add-padding": "true", "user-agent": "Cherishly password check" },
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) throw new Error(String(r.status));
    return new Response(await r.text(), {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        // the same answer for everyone who asks for this prefix
        "cache-control": "public, max-age=86400",
      },
    });
  } catch {
    return new Response("The list could not be reached.", {
      status: 503,
      headers: { "cache-control": "no-store" },
    });
  }
}
