import { assertEquals } from "jsr:@std/assert@1";
import { handle, ownsProfileLink } from "./index.ts";

const AUTHORITY = "did:plc:abcdefghijklmnopqrstuvwx";
const SPACE = `at:space/${AUTHORITY}/com.opendatingprotocol.datingSpace/main`;
const MEMBER_DID = "did:plc:bcdefghijklmnopqrstuvwxy";
const OWNER = "00000000-0000-4000-8000-0000000000a1";
const PARTNER = "00000000-0000-4000-8000-0000000000a2";
const HOUSEHOLD = "hh_couple";

const b64 = (value: unknown) =>
  btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
/** A delegation token for the shared Space, as a member's browser sends it (unchecked until the authority sees it). */
const token =
  b64({ alg: "ES256" }) +
  "." +
  b64({ iss: MEMBER_DID, sub: SPACE, exp: Math.floor(Date.now() / 1000) + 600 }) +
  ".signature";

type Link = {
  household_id: string;
  did: string;
  listing_uri: string;
  space_uri: null;
  author_user_id: string | null;
};
/** `null` is a link whose author has deleted their account (the column is `on delete set null`). */
const legacyLink = (author: string | null): Link => ({
  household_id: HOUSEHOLD,
  did: MEMBER_DID,
  listing_uri: `${SPACE}/${MEMBER_DID}/com.opendatingprotocol.listing/3lzaaaaaaaaaa`,
  space_uri: null,
  author_user_id: author,
});

/** One request from a signed-in member, against fixtures for Supabase and the Space authority. */
async function call(
  body: Record<string, unknown>,
  who: {
    userId: string;
    position: number;
    link: Link | null;
    syncAllowed?: boolean;
    /** The lowest position among the household's joined people (0 unless its first person left). */
    first?: number;
    /** What the member rescan lease answers (a run id, or null while it is taken). */
    memberLease?: string | null;
  },
) {
  const env = {
    ODP_SPACE_URI: SPACE,
    SUPABASE_URL: "https://db.test.invalid",
    SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: "fixture-public" }),
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: "fixture-service" }),
  };
  const old = Object.keys(env).map((key) => [key, Deno.env.get(key)] as const);
  const originalFetch = globalThis.fetch;
  const asked: string[] = [];
  const written: string[] = [];
  const rpcArgs: Record<string, unknown> = {};
  try {
    for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
    globalThis.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(request.url);
      const method = request.method;
      asked.push(url.pathname);
      const one = (row: unknown) =>
        (request.headers.get("accept") ?? "").includes("vnd.pgrst.object")
          ? Response.json(row)
          : Response.json(row === null ? [] : [row]);
      if (url.pathname === "/auth/v1/user")
        return Response.json({
          id: who.userId,
          aud: "authenticated",
          role: "authenticated",
          email: "member@test.invalid",
          email_confirmed_at: "2026-01-01T00:00:00Z",
          app_metadata: {},
          user_metadata: {},
          created_at: "2026-01-01T00:00:00Z",
        });
      if (url.pathname.startsWith("/rest/v1/rpc/")) {
        const name = url.pathname.slice("/rest/v1/rpc/".length);
        rpcArgs[name] = await request.json().catch(() => null);
        if (name === "claim_member_odp_sync") return Response.json(who.syncAllowed ?? true);
        if (name === "claim_scheduled_odp_sync") return Response.json(null);
        if (name === "claim_member_odp_lease") return Response.json(who.memberLease ?? null);
        if (name === "finish_member_odp_lease") return Response.json(null);
        throw new Error(`Unexpected fixture call: ${name}`);
      }
      if (url.pathname === "/xrpc/com.atproto.space.authorizeSpaceSync")
        return Response.json({ error: "Forbidden" }, { status: 403 });
      if (method !== "GET") {
        written.push(url.pathname);
        throw new Error(`Unexpected write: ${method} ${url.pathname}`);
      }
      if (url.pathname === "/rest/v1/accounts")
        return one({
          person_id: "p_member",
          age: 30,
          adult_confirmed_at: "2026-01-01",
          consent_at: "2026-01-01",
        });
      // the household's first joined person (asked as a list, ordered), or the member's own row
      if (url.pathname === "/rest/v1/people" && url.searchParams.has("order")) {
        assertEquals(url.searchParams.get("joined"), "eq.true");
        return Response.json([{ position: who.first ?? 0 }]);
      }
      if (url.pathname === "/rest/v1/people")
        return one({ household_id: HOUSEHOLD, position: who.position });
      if (url.pathname === "/rest/v1/odp_profile_links") return one(who.link);
      throw new Error(`Unexpected fixture request: ${url.pathname}`);
    };
    const response = await handle(
      new Request("https://db.test.invalid/functions/v1/odp-bind", {
        method: "POST",
        headers: {
          authorization: "Bearer member-session",
          origin: "https://cherishly.love",
          "content-type": "application/json",
        },
        body: JSON.stringify({ delegationToken: token, ...body }),
      }),
    );
    return { status: response.status, body: await response.json(), asked, written, rpcArgs };
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of old) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
}

const NOT_OWNER = { error: "Only the profile owner can connect this Space" };
const AUTHORITY_ASKED = "/xrpc/com.atproto.space.authorizeSpaceSync";

Deno.test(
  "only the one who linked a profile, or its first person before that, owns the link",
  () => {
    assertEquals(ownsProfileLink(null, PARTNER, 0), true);
    assertEquals(ownsProfileLink(null, PARTNER, 1), false);
    assertEquals(ownsProfileLink({ author_user_id: OWNER }, OWNER, 1), true);
    assertEquals(ownsProfileLink({ author_user_id: OWNER }, PARTNER, 0), false);
    // a partner who joined later never takes over while the one who linked it is still here
    assertEquals(ownsProfileLink({ author_user_id: OWNER }, PARTNER, 1, 1), false);
  },
);

Deno.test(
  "once the one who linked a profile has deleted their account, its first person owns the link",
  () => {
    assertEquals(ownsProfileLink({ author_user_id: null }, PARTNER, 0), true);
    assertEquals(ownsProfileLink({ author_user_id: null }, PARTNER, 1), false);
    // positions are not renumbered when someone leaves: the first person left is the owner
    assertEquals(ownsProfileLink({ author_user_id: null }, PARTNER, 1, 1), true);
    assertEquals(ownsProfileLink({ author_user_id: null }, PARTNER, 2, 1), false);
    // a household with no joined person left has no owner
    assertEquals(ownsProfileLink({ author_user_id: null }, PARTNER, 0, null), false);
    // the same rule before anything is linked, after the first person left
    assertEquals(ownsProfileLink(null, PARTNER, 1, 1), true);
  },
);

Deno.test(
  "a link whose author account is gone can be refreshed by the household's first person left",
  async () => {
    const refresh = await call(
      { operation: "refreshOwn" },
      { userId: PARTNER, position: 1, first: 1, link: legacyLink(null) },
    );
    assertEquals(refresh.asked.includes(AUTHORITY_ASKED), true);
    assertEquals(refresh.body, { error: "AT account is not authorized for this Space" });
    // a later partner behind that first person still may not
    const later = await call(
      { operation: "refreshOwn" },
      { userId: PARTNER, position: 2, first: 1, link: legacyLink(null) },
    );
    assertEquals(later.status, 403);
    assertEquals(later.body, NOT_OWNER);
    assertEquals(later.asked.includes(AUTHORITY_ASKED), false);
    assertEquals(later.written, []);
  },
);

Deno.test("a second partner cannot take over a profile nobody has linked yet", async () => {
  const result = await call(
    { ownerMemberKey: "partner" },
    { userId: PARTNER, position: 1, link: null },
  );
  assertEquals(result.status, 403);
  assertEquals(result.body, NOT_OWNER);
  // refused before the Space authority is asked and before anything is written
  assertEquals(result.asked.includes(AUTHORITY_ASKED), false);
  assertEquals(result.written, []);
});

Deno.test("nobody but the one who linked a profile may link it again or refresh it", async () => {
  for (const operation of [undefined, "refreshOwn"]) {
    const result = await call(
      { ownerMemberKey: "owner", ...(operation ? { operation } : {}) },
      { userId: PARTNER, position: 0, link: legacyLink(OWNER) },
    );
    assertEquals(result.status, 403, `operation ${operation ?? "link"}`);
    assertEquals(result.body, NOT_OWNER);
    assertEquals(result.asked.includes(AUTHORITY_ASKED), false);
    assertEquals(result.written, []);
  }
});

Deno.test("the owner gets past the check to the Space authority", async () => {
  const first = await call({ ownerMemberKey: "owner" }, { userId: OWNER, position: 0, link: null });
  assertEquals(first.asked.includes(AUTHORITY_ASKED), true);
  assertEquals(first.body, { error: "AT account is not authorized for this Space" });
  const refresh = await call(
    { operation: "refreshOwn" },
    { userId: OWNER, position: 1, link: legacyLink(OWNER) },
  );
  assertEquals(refresh.asked.includes(AUTHORITY_ASKED), true);
});

Deno.test(
  "a household asking to rescan again within the minute is told it was skipped, and nothing runs",
  async () => {
    const result = await call(
      { operation: "sync" },
      { userId: PARTNER, position: 1, link: null, syncAllowed: false },
    );
    assertEquals(result.status, 200);
    assertEquals(result.body, { ok: true, updated: 0, failed: 0, skipped: true });
    assertEquals(result.rpcArgs.claim_member_odp_sync, { p_household_id: HOUSEHOLD });
    assertEquals("claim_scheduled_odp_sync" in result.rpcArgs, false);
    assertEquals(result.asked.includes(AUTHORITY_ASKED), false);
  },
);

Deno.test(
  "a rescan the minute allows takes the member rescan lease, never the scheduled run's",
  async () => {
    const result = await call(
      { operation: "sync" },
      { userId: PARTNER, position: 1, link: null, syncAllowed: true, memberLease: null },
    );
    assertEquals(result.status, 200);
    assertEquals(result.body, { ok: true, updated: 0, failed: 0, skipped: true });
    assertEquals("claim_member_odp_lease" in result.rpcArgs, true);
    assertEquals("claim_scheduled_odp_sync" in result.rpcArgs, false);
    assertEquals("finish_odp_sync" in result.rpcArgs, false);
    assertEquals(result.asked.includes(AUTHORITY_ASKED), false);
  },
);

Deno.test("a rescan that gets the member lease runs and gives the lease back", async () => {
  const result = await call(
    { operation: "sync" },
    { userId: PARTNER, position: 1, link: null, syncAllowed: true, memberLease: "member-run-1" },
  );
  // the fixture's Space authority refuses, so the rescan fails, and the lease is given back anyway
  assertEquals(result.status, 503);
  assertEquals(result.asked.includes(AUTHORITY_ASKED), true);
  assertEquals(result.rpcArgs.finish_member_odp_lease, { p_run_id: "member-run-1" });
  assertEquals("claim_scheduled_odp_sync" in result.rpcArgs, false);
});
