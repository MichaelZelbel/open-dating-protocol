import { assertEquals } from "jsr:@std/assert";
import { jwtClaims, lastSignInAt, sessionIdOf, signedInRecently } from "./recovery-export.ts";

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const seconds = (ms: number) => Math.floor(ms / 1000);
const b64url = (value: unknown) =>
  btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
/** A session token as Supabase Auth writes it (the signature is not read here). */
const token = (claims: Record<string, unknown>) =>
  `${b64url({ alg: "ES256", typ: "JWT" })}.${b64url(claims)}.signature`;

Deno.test("a sign-in from the last ten minutes may have the recovery file", () => {
  // an emailed code or link, the Telegram sign-in (recorded as otp), a provider, a wallet, a passkey
  for (const method of ["otp", "magiclink", "oauth", "sso/saml", "web3", "passkey"])
    assertEquals(
      signedInRecently(token({ amr: [{ method, timestamp: seconds(NOW - 9 * 60_000) }] }), NOW),
      true,
      method,
    );
});

Deno.test(
  "a password, an authenticator code or any other way in does not count, however fresh",
  () => {
    // a stolen session can set a new password and sign in with it, or enrol its own authenticator
    for (const method of [
      "password",
      "totp",
      "mfa/totp",
      "mfa/phone",
      "mfa/webauthn",
      "recovery",
      "invite",
      "email/signup",
      "email_change",
      "anonymous",
      "token_refresh",
      "oauth_provider/authorization_code",
      "OTP",
      "",
    ])
      assertEquals(
        signedInRecently(token({ amr: [{ method, timestamp: seconds(NOW - 60_000) }] }), NOW),
        false,
        method,
      );
  },
);

Deno.test("an older sign-in, however freshly refreshed, may not", () => {
  // the token itself is brand new (a refresh), but the session signed in an hour ago
  const refreshed = token({
    iat: seconds(NOW),
    exp: seconds(NOW + 3600_000),
    amr: [{ method: "oauth", timestamp: seconds(NOW - 60 * 60_000) }],
  });
  assertEquals(signedInRecently(refreshed, NOW), false);
  assertEquals(
    signedInRecently(
      token({ amr: [{ method: "otp", timestamp: seconds(NOW - 11 * 60_000) }] }),
      NOW,
    ),
    false,
  );
});

Deno.test("the newest sign-in that counts is the one read", () => {
  const claims = {
    amr: [
      { method: "oauth", timestamp: seconds(NOW - 3 * 3600_000) },
      { method: "otp", timestamp: seconds(NOW - 2 * 60_000) },
    ],
  };
  assertEquals(lastSignInAt(claims), seconds(NOW - 2 * 60_000) * 1000);
  assertEquals(signedInRecently(token(claims), NOW), true);
  // an old email sign-in, then just now a new password or an authenticator: still too old
  const raised = {
    amr: [
      { method: "otp", timestamp: seconds(NOW - 3 * 3600_000) },
      { method: "password", timestamp: seconds(NOW - 60_000) },
      { method: "totp", timestamp: seconds(NOW - 30_000) },
      { method: "token_refresh", timestamp: seconds(NOW) },
    ],
  };
  assertEquals(lastSignInAt(raised), seconds(NOW - 3 * 3600_000) * 1000);
  assertEquals(signedInRecently(token(raised), NOW), false);
});

Deno.test("a token with no usable sign-in time is refused", () => {
  for (const claims of [
    {},
    { amr: [] },
    { amr: ["pwd"] },
    { amr: [{ method: "otp" }] },
    { amr: [{ method: "otp", timestamp: "1765281600" }] },
    { amr: [{ timestamp: seconds(NOW) }] },
    // more than a minute in the future is not a real sign-in time
    { amr: [{ method: "otp", timestamp: seconds(NOW + 5 * 60_000) }] },
  ])
    assertEquals(signedInRecently(token(claims), NOW), false, JSON.stringify(claims));
  for (const broken of ["", "cherishly-session", "a.b.c", "a.%%%.c", `x.${b64url([1, 2])}.y`])
    assertEquals(signedInRecently(broken, NOW), false, broken);
  assertEquals(jwtClaims("x.!!!.y"), null);
});

Deno.test("the session id is kept only when it is one", () => {
  assertEquals(
    sessionIdOf(token({ session_id: "0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9" })),
    "0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9",
  );
  assertEquals(sessionIdOf(token({ session_id: "'; drop table x" })), null);
  assertEquals(sessionIdOf(token({})), null);
});
