import { assertEquals, assertRejects } from "jsr:@std/assert";
import type { SupabaseClient } from "@supabase/supabase-js";
import { mintAssistantSession } from "./index.ts";

const actor = {
  user_id: "11111111-1111-4111-8111-111111111111",
  person_id: "p_fay",
  email: "fay@example.invalid",
  email_confirmed_at: "2026-11-25T00:00:00Z",
};

Deno.test("the assistant's server-minted member session stays inside one request and is revoked", async () => {
  const events: unknown[] = [];
  const admin = {
    auth: { admin: {
      generateLink: async (input: unknown) => {
        events.push({ generateLink: input });
        return { data: { properties: { hashed_token: "one-time-hash" } }, error: null };
      },
      signOut: async (token: string, scope: string) => {
        events.push({ signOut: { token, scope } }); return { error: null };
      },
    } },
  } as unknown as SupabaseClient;
  const auth = {
    auth: { verifyOtp: async (input: unknown) => {
      events.push({ verifyOtp: input });
      return { data: { user: { id: actor.user_id }, session: { access_token: "request-only-session" } }, error: null };
    } },
  } as unknown as SupabaseClient;
  const minted = await mintAssistantSession(auth, admin, actor);
  assertEquals(minted.accessToken, "request-only-session");
  await minted.revoke();
  assertEquals(events, [
    { generateLink: { type: "magiclink", email: actor.email } },
    { verifyOtp: { type: "magiclink", token_hash: "one-time-hash" } },
    { signOut: { token: "request-only-session", scope: "local" } },
  ]);
});

Deno.test("a minted session for another user is refused", async () => {
  const revoked: string[] = [];
  const admin = { auth: { admin: { generateLink: async () => ({
    data: { properties: { hashed_token: "one-time-hash" } }, error: null,
  }), signOut: async (token: string) => { revoked.push(token); return { error: null }; } } } } as unknown as SupabaseClient;
  const auth = { auth: { verifyOtp: async () => ({
    data: { user: { id: "another-user" }, session: { access_token: "wrong-session" } }, error: null,
  }) } } as unknown as SupabaseClient;
  await assertRejects(() => mintAssistantSession(auth, admin, actor), Error,
    "did not match the assistant key");
  assertEquals(revoked, ["wrong-session"]);
});
