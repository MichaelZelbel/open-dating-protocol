// "Did this person sign in just now?", read from the session token itself. The recovery file (the
// password and recovery key of the member's portable account) is only handed to a sign-in made in
// the last ten minutes, so a stolen or long-lived session cannot take it.
//
// Supabase Auth writes into every access token an `amr` list with one entry per way the session was
// signed in (`password`, `otp` for an email link, the Telegram sign-in or the Bluesky one, `oauth`,
// ...) and the time of it. Refreshing the token copies those entries unchanged (supabase/auth
// internal/tokens/service.go: RefreshTokenGrant reads the session's claims and writes none), so the
// newest time is the last real sign-in of this session, however often the token was refreshed since.
//
// Only a way in that a stolen session cannot perform by itself counts. A session can write a fresh
// `password` entry (set a new password through PUT /user, then sign in with it) or a fresh `totp`
// entry (enrol its own authenticator and verify it) without the member, so neither counts. What
// counts needs the member's mailbox, provider account, Telegram or Bluesky account: an emailed code
// or link (`otp`, `magiclink`; the Telegram and the Bluesky sign-in are a magic link the browser
// verifies with verifyOtp, which Supabase Auth records as `otp`), a provider (`oauth`, `sso/saml`), a
// wallet (`web3`) or a passkey.
//
// The token must already have been checked by Supabase Auth (getUser with the same token) before
// this reads it: here it is only decoded, not verified.

export const RECENT_SIGN_IN_MINUTES = 10;
export const RECENT_SIGN_IN = "For your safety, please sign in again to download your keys.";
// The database counts them (claim_recovery_export, migration 0082): three in any 24 hours.
export const EXPORT_LIMIT =
  "You have downloaded your account recovery file three times today. You can download it again tomorrow.";

/** The `amr` methods that count as a fresh sign-in for the recovery file; every other is ignored. */
export const RECENT_SIGN_IN_METHODS: ReadonlySet<string> = new Set([
  "otp",
  "magiclink",
  "oauth",
  "sso/saml",
  "web3",
  "passkey",
]);

/** The claims of a JWT, or null when it is not one. Decoding only: the caller verified it. */
export function jwtClaims(token: string): Record<string, unknown> | null {
  const part = token.split(".")[1];
  if (!part || part.length > 16_384) return null;
  try {
    const padded =
      part.replaceAll("-", "+").replaceAll("_", "/") + "===".slice((part.length + 3) % 4);
    const text = new TextDecoder().decode(Uint8Array.from(atob(padded), (c) => c.charCodeAt(0)));
    const claims = JSON.parse(text) as unknown;
    return claims && typeof claims === "object" && !Array.isArray(claims)
      ? (claims as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** When this session last signed in a way that counts (milliseconds), from the newest such `amr` entry; null if none. */
export function lastSignInAt(claims: Record<string, unknown> | null): number | null {
  const amr = claims?.["amr"];
  if (!Array.isArray(amr)) return null;
  let newest: number | null = null;
  for (const entry of amr) {
    if (!entry || typeof entry !== "object") continue;
    const { method, timestamp } = entry as { method?: unknown; timestamp?: unknown };
    if (typeof method !== "string" || !RECENT_SIGN_IN_METHODS.has(method)) continue;
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp) || timestamp <= 0) continue;
    if (newest === null || timestamp * 1000 > newest) newest = timestamp * 1000;
  }
  return newest;
}

/** True when the token's session signed in within the last ten minutes (a minute of clock slack ahead). */
export function signedInRecently(token: string, now = Date.now()): boolean {
  const at = lastSignInAt(jwtClaims(token));
  return at !== null && at <= now + 60_000 && now - at <= RECENT_SIGN_IN_MINUTES * 60_000;
}

/** The session id in the token, for the export log; null when it is missing or not a uuid. */
export function sessionIdOf(token: string): string | null {
  const id = jwtClaims(token)?.["session_id"];
  return typeof id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
    ? id
    : null;
}
