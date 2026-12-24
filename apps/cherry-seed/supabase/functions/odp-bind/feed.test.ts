import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { projectFeedEvents } from "./feed.ts";

Deno.test("a transient projection failure never skips a later deletion", async () => {
  const events = [{ seq: 1, removed: false }, { seq: 2, removed: true }];
  let cursor = 0;
  let failDelete = true;
  const applied: number[] = [];
  const project = async (event: typeof events[number]) => {
    if (event.removed && failDelete) throw new Error("temporary PDS outage");
    applied.push(event.seq);
  };
  const persist = async (next: number) => { cursor = next; };
  await assertRejects(() => projectFeedEvents(events, cursor, project, persist), Error, "temporary PDS outage");
  assertEquals(cursor, 1);
  failDelete = false;
  await projectFeedEvents(events.filter((event) => event.seq > cursor), cursor, project, persist);
  assertEquals(cursor, 2);
  assertEquals(applied, [1, 2]);
});

Deno.test("sample bootstrap scans writers with the beta Space and a signature for its authority", async () => {
  const { handle } = await import("./index.ts");
  const authority = "did:plc:abcdefghijklmnopqrstuvwx";
  const space = `at:space/${authority}/com.opendatingprotocol.datingSpace/main`;
  const env = {
    ODP_SPACE_URI: space,
    ODP_WEBHOOK_TOKEN: "fixture-webhook",
    ODP_FEED_TOKEN: "fixture-feed",
    SUPABASE_URL: "https://db.test.invalid",
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: "fixture-service" }),
  };
  const old = Object.keys(env).map((key) => [key, Deno.env.get(key)] as const);
  const originalFetch = globalThis.fetch;
  let scanned = false;
  try {
    for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname === "/v1/space/credential") return Response.json({ credential: "fixture", spaceUri: space });
      if (url.pathname === "/xrpc/com.atproto.space.listWriters") {
        assertEquals(url.searchParams.get("space"), space);
        const headers = new Headers(init?.headers);
        assertEquals(headers.get("atproto-space-audience"), authority);
        assertEquals(headers.get("authorization"), "Atproto-Space-Credential fixture");
        scanned = true;
        return Response.json({ repos: [] });
      }
      if (url.pathname === "/rest/v1/rpc/claim_scheduled_odp_sync") return Response.json({ run_id: "fixture-lease" });
      if (url.pathname === "/rest/v1/rpc/finish_odp_sync") return Response.json(null);
      if (url.pathname === "/rest/v1/odp_profile_links") return Response.json([]);
      throw new Error(`Unexpected fixture request: ${url.pathname}`);
    };
    const response = await handle(new Request("https://db.test.invalid/functions/v1/odp-bind", {
      method: "POST",
      headers: { authorization: "Bearer fixture-webhook", "content-type": "application/json" },
      body: JSON.stringify({ operation: "sampleBootstrap" }),
    }));
    assertEquals(await response.json(), { ok: true, updated: 0, failed: 0 });
    assertEquals(scanned, true);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of old) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
});
