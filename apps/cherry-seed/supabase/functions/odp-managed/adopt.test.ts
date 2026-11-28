import { assertEquals } from "jsr:@std/assert";
import { handle } from "./index.ts";

const ID = "11111111-1111-4111-8111-111111111111";
const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { "content-type": "application/json" },
});

type World = { managedDid: string | null; link: { author: string | null; sourceHome: string | null } | null; written: string[] };

/** Runs one adopt request against a fake database; `env` decides whether the demo bridge is on. */
async function adopt(env: Record<string, string>, world: World): Promise<Response> {
  const previousFetch = globalThis.fetch;
  const names = ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_SECRET_KEYS", "ODP_LAB_MODE", "ODP_DEMO_IDENTITY_BRIDGE"];
  const old = names.map((name) => [name, Deno.env.get(name)] as const);
  for (const name of names) Deno.env.delete(name);
  for (const [name, value] of Object.entries({
    SUPABASE_URL: "https://supabase.test", SUPABASE_PUBLISHABLE_KEYS: '{"default":"public-key"}',
    SUPABASE_SECRET_KEYS: '{"default":"service-key"}', ...env,
  })) Deno.env.set(name, value);
  globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (url.pathname === "/auth/v1/user") return Promise.resolve(json({ id: ID, email: "member@example.invalid", email_confirmed_at: "2026-11-16T00:00:00Z" }));
    if (url.pathname === "/rest/v1/rpc/claim_odp_owner_migration") return Promise.resolve(json("claim-1"));
    if (url.pathname === "/rest/v1/rpc/finish_odp_owner_migration") return Promise.resolve(json(null));
    if (method !== "GET") { world.written.push(`${method} ${url.pathname}`); return Promise.resolve(json([])); }
    if (url.pathname === "/rest/v1/accounts") return Promise.resolve(json({ person_id: "person-1", age: 30, adult_confirmed_at: "2026-11-16T00:00:00Z", consent_at: "2026-11-16T00:00:00Z" }));
    if (url.pathname === "/rest/v1/odp_managed_accounts") return Promise.resolve(json(world.managedDid === null ? null : { user_id: ID, did: world.managedDid }));
    if (url.pathname === "/rest/v1/odp_profile_links") return Promise.resolve(json(world.link && { household_id: "hh_odp_1", author_user_id: world.link.author, source_home: world.link.sourceHome }));
    if (url.pathname === "/rest/v1/people") return Promise.resolve(json({ id: "p_odp_1" }));
    throw new Error(`Unexpected request: ${method} ${url}`);
  };
  try {
    return await handle(new Request("https://supabase.test/functions/v1/odp-managed", {
      method: "POST", headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify({ operation: "adopt-projected-profile" }),
    }));
  } finally {
    globalThis.fetch = previousFetch;
    for (const [name, value] of old) value === undefined ? Deno.env.delete(name) : Deno.env.set(name, value);
  }
}

const bridge = { ODP_LAB_MODE: "true", ODP_DEMO_IDENTITY_BRIDGE: "true" };
const world = (over: Partial<World> = {}): World => ({ managedDid: DID, link: { author: null, sourceHome: "local" }, written: [], ...over });

Deno.test("adopting a projected profile is refused, and writes nothing, unless the lab bridge is on", async () => {
  for (const env of [{}, { ODP_DEMO_IDENTITY_BRIDGE: "true" }, { ODP_LAB_MODE: "true" }]) {
    const state = world();
    const response = await adopt(env, state);
    assertEquals(response.status, 400);
    assertEquals((await response.json()).error, "Unknown operation");
    assertEquals(state.written, []);
  }
});

Deno.test("the bridge is refused next to a database that is not the lab's", async () => {
  const state = world();
  const response = await adopt({ ...bridge, SUPABASE_URL: "https://real-project.supabase.co" }, state);
  assertEquals(response.status, 503);
  assertEquals(state.written, []);
});

Deno.test("with the bridge on, the member becomes the author of the projected profile", async () => {
  const state = world();
  const response = await adopt(bridge, state);
  assertEquals(response.status, 200);
  assertEquals((await response.json()).householdId, "hh_odp_1");
  assertEquals(state.written.sort(), ["PATCH /rest/v1/accounts", "PATCH /rest/v1/odp_profile_links", "PATCH /rest/v1/people"]);
});

Deno.test("adopting needs a portable account and a projected profile nobody else owns", async () => {
  const other = "22222222-2222-4222-8222-222222222222";
  for (const [over, status] of [
    [{ managedDid: null }, 409], [{ link: null }, 404],
    [{ link: { author: other, sourceHome: null } }, 409], [{ link: { author: null, sourceHome: null } }, 409],
  ] as const) {
    const state = world(over);
    assertEquals((await adopt(bridge, state)).status, status);
    assertEquals(state.written, []);
  }
});

Deno.test("adopting twice changes nothing the second time", async () => {
  const state = world({ link: { author: ID, sourceHome: null } });
  assertEquals((await adopt(bridge, state)).status, 200);
  assertEquals(state.written, []);
});
