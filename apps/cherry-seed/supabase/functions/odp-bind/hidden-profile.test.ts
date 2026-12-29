// "Hide from Browse" keeps a member's words (review of 0.15.2). The member's own Space says "off", and the
// refresh of the profile here, scheduled or asked for, then only hides it. It is emptied when its record
// is gone or unreadable, never because it is switched off.
import { assertEquals } from "jsr:@std/assert@1";
import { FakeSupabase } from "../../../tools/home-lab/fake-supabase.ts";
import { ownerSpaceUri } from "../_shared/owner-spaces.ts";
import { handle } from "./index.ts";

type Value = Record<string, unknown>;
const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const USER = "00000000-0000-4000-8000-0000000000a1";
const HOME = "https://pds.home.test";
/** The public home, which holds the shared Space whatever a member's own home is. */
const PUBLIC_HOME = "https://pds.opendatingprotocol.com";
const PROFILE = "com.opendatingprotocol.profile";
const LISTING = "com.opendatingprotocol.listing";
const SPACE = ownerSpaceUri(DID);
const SHARED = "at:space/did:plc:sharedaaaaaaaaaaaaaaaaaa/com.opendatingprotocol.datingSpace/main";
const WEBHOOK = "webhook-token-webhook-token";
const RATE_LIMIT_KEY = "made-up-key-for-tests-0123456789-abcdef";

/** The member's own records, as another visit of the refresh finds them. */
const records = () => ({
  profile: {
    $type: PROFILE,
    kind: "single",
    displayName: "Anna",
    about: "I bake bread and build worlds.",
    homeBase: "Riga",
    people: [
      {
        memberKey: "anna",
        name: "Anna",
        age: 34,
        genders: [{ value: "Woman" }],
        boundaries: [{ value: "No smoking" }],
        interests: [{ value: "baking" }],
      },
    ],
  } as Value | null,
  listing: {
    $type: LISTING,
    createdBy: "https://cherishly.love",
    profile: `${SPACE}/${DID}/${PROFILE}/self`,
    headline: "Bread and worlds",
    note: "Say hello",
    meet: [{ value: "Man" }],
    openTo: [{ value: "dating" }],
    where: [{ value: "vrchat" }],
    city: "Riga",
    boundaries: [],
    timing: { kind: "open" },
    status: "on",
    createdAt: "2026-12-01T00:00:00Z",
  } as Value | null,
});

async function inWorld(
  run: (world: {
    db: FakeSupabase;
    records: ReturnType<typeof records>;
    ask: (operation: string, details?: Value) => Promise<Value>;
    scheduled: () => Promise<Value>;
    row: (table: string) => Value;
    /** every call to the home: what it was, and whether it has a time limit and follows no redirect */
    calls: { name: string; bounded: boolean; key: string | null }[];
    /** the home's answer to everything, instead of its own */
    home: { refuses: number | null };
  }) => Promise<void>,
) {
  const db = new FakeSupabase();
  const space = records();
  db.users.set("session", {
    id: USER,
    email: "anna@test.invalid",
    email_confirmed_at: "2026-01-01T00:00:00Z",
  });
  db.table("accounts").push({
    user_id: USER,
    person_id: "p_anna",
    age: 34,
    adult_confirmed_at: "2026-01-01",
    consent_at: "2026-01-01",
  });
  db.table("odp_managed_accounts").push({ user_id: USER, did: DID, home: "lab" });
  db.table("households").push({
    id: "hh_anna",
    kind: "single",
    display_name: "Anna",
    about: "I bake bread.",
    home_base: "Riga",
  });
  db.table("people").push({
    id: "p_anna",
    household_id: "hh_anna",
    position: 0,
    joined: true,
    name: "Anna",
    age: 34,
    genders: ["Woman"],
  });
  db.table("listings").push({
    id: "li_anna",
    household_id: "hh_anna",
    retired_at: null,
    status: "on",
    headline: "Bread",
    city: "Riga",
  });
  db.table("odp_member_links").push({
    person_id: "p_anna",
    household_id: "hh_anna",
    member_key: "anna",
  });
  db.table("odp_profile_links").push({
    household_id: "hh_anna",
    did: DID,
    listing_uri: `${SPACE}/${DID}/${LISTING}/3lzaaaaaaaaaa`,
    space_uri: SPACE,
    author_user_id: USER,
    active: true,
    source_home: null,
  });
  // the two database functions as 0056 and 0108 have them
  db.rpcs["hide_odp_profile"] = () => {
    db.table("odp_profile_links")[0]!["active"] = false;
    db.table("listings")[0]!["status"] = "off";
    return null;
  };
  db.rpcs["inactivate_odp_profile_if_current"] = () => {
    db.rpcs["hide_odp_profile"]!({}, db);
    Object.assign(db.table("listings")[0]!, { headline: "Removed profile", city: null });
    Object.assign(db.table("households")[0]!, {
      display_name: "Removed profile",
      about: "",
      home_base: null,
    });
    Object.assign(db.table("people")[0]!, { name: "Member", age: 0, genders: ["Another word"] });
    return null;
  };
  db.rpcs["odp_departed_keys"] = () => [];
  db.rpcs["claim_odp_owner_migration"] = () => "claim";
  db.rpcs["finish_odp_owner_migration"] = () => null;
  db.rpcs["claim_scheduled_odp_sync"] = () => ({ run_id: "run" });
  db.rpcs["finish_odp_sync"] = () => null;

  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.privateKey)), kid: "test" };
  const env: Record<string, string> = {
    ODP_LAB_MODE: "true",
    ODP_PLC_URL: "https://plc.test",
    SUPABASE_URL: "https://supabase.test",
    SUPABASE_PUBLISHABLE_KEYS: '{"default":"public"}',
    SUPABASE_SECRET_KEYS: '{"default":"service"}',
    ODP_WEBHOOK_TOKEN: WEBHOOK,
    ODP_SPACE_URI: SHARED,
    ODP_HOMES: JSON.stringify({
      primary: "lab",
      defaultBackup: null,
      homes: [
        {
          id: "lab",
          name: "Test home",
          pdsUrl: HOME,
          handleDomain: "home.test",
          accountsUrl: "https://accounts.home.test",
          spaceUri: SHARED,
          appJwk: jwk,
          rateLimitKey: RATE_LIMIT_KEY,
        },
      ],
    }),
  };
  const before = Object.keys(env).map((name) => [name, Deno.env.get(name)] as const);
  const originalFetch = globalThis.fetch;
  for (const [name, value] of Object.entries(env)) Deno.env.set(name, value);
  const calls: { name: string; bounded: boolean; key: string | null }[] = [];
  const home = { refuses: null as number | null };
  globalThis.fetch = async (input, init) => {
    const request = new Request(input as RequestInfo, init);
    const url = new URL(request.url);
    if (url.hostname === "supabase.test") return await db.handle(request);
    const atHome = url.origin === HOME || url.origin === PUBLIC_HOME;
    if (atHome)
      calls.push({
        name: url.pathname.split(".").at(-1)!,
        bounded: init?.signal instanceof AbortSignal && init.redirect === "error",
        key: request.headers.get("x-ratelimit-bypass"),
      });
    if (atHome && home.refuses)
      return Response.json({ error: "RateLimitExceeded" }, { status: home.refuses });
    if (url.hostname === "plc.test")
      return Response.json({
        id: DID,
        service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: HOME }],
      });
    if (atHome && url.pathname.endsWith("authorizeSpaceSync"))
      return Response.json({ credential: "read" });
    if (atHome && url.pathname.endsWith("listWriters"))
      return Response.json({ repos: [{ repo: DID }] });
    if (url.origin === HOME && url.pathname.endsWith("listRecords")) {
      const own = url.searchParams.get("collection") === PROFILE;
      const value = own ? space.profile : space.listing;
      return Response.json({
        records: value ? [{ rkey: own ? "self" : "3lzaaaaaaaaaa", value }] : [],
      });
    }
    return Response.json({ error: "Away" }, { status: 503 });
  };
  const call = async (authorization: string, body: Value) => {
    const response = await handle(
      new Request("https://supabase.test/functions/v1/odp-bind", {
        method: "POST",
        headers: { authorization, origin: "https://cherishly.love" },
        body: JSON.stringify(body),
      }),
    );
    const answer = (await response.json()) as Value;
    assertEquals([response.status, answer], [home.refuses ?? 200, answer]);
    return answer;
  };
  try {
    await run({
      db,
      records: space,
      ask: (operation, details = {}) => call("Bearer session", { operation, ...details }),
      scheduled: () => call(`Bearer ${WEBHOOK}`, { operation: "scheduled" }),
      row: (table) => db.table(table)[0]!,
      calls,
      home,
    });
  } finally {
    globalThis.fetch = originalFetch;
    for (const [name, value] of before) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
}

const words = (row: (table: string) => Value) => ({
  name: row("households")["display_name"],
  about: row("households")["about"],
  home: row("households")["home_base"],
  person: row("people")["name"],
  age: row("people")["age"],
  headline: row("listings")["headline"],
  city: row("listings")["city"],
});
const ANNA = {
  name: "Anna",
  about: "I bake bread and build worlds.",
  home: "Riga",
  person: "Anna",
  age: 34,
  headline: "Bread and worlds",
  city: "Riga",
};

Deno.test(
  "the scheduled refresh hides a profile that is switched off and keeps its words",
  async () => {
    await inWorld(async ({ db, records, scheduled, row }) => {
      records.listing!["status"] = "off";
      await scheduled();
      assertEquals(words(row), ANNA);
      assertEquals([row("odp_profile_links")["active"], row("listings")["status"]], [false, "off"]);
      // and a change made meanwhile still arrives, without showing the profile
      records.profile!["about"] = "Only bread now.";
      await scheduled();
      assertEquals(words(row), { ...ANNA, about: "Only bread now." });
      assertEquals([row("odp_profile_links")["active"], row("listings")["status"]], [false, "off"]);
      assertEquals(
        db.log.some((entry) => entry.target.startsWith("rpc:inactivate")),
        false,
      );
    });
  },
);

Deno.test(
  "a profile that is shown again is visible with the refresh the app asks for",
  async () => {
    await inWorld(async ({ records, ask, row }) => {
      records.listing!["status"] = "off";
      assertEquals(await ask("refreshOwner"), { ok: true, active: false });
      records.listing!["status"] = "on";
      assertEquals(await ask("refreshOwner"), { ok: true, active: true });
      assertEquals(words(row), ANNA);
      assertEquals([row("odp_profile_links")["active"], row("listings")["status"]], [true, "on"]);
    });
  },
);

Deno.test("saving an edit while the profile is hidden does not show it", async () => {
  await inWorld(async ({ records, ask, row }) => {
    records.listing!["status"] = "off";
    await ask("bindOwner", { ownerMemberKey: "anna" });
    assertEquals(words(row), ANNA);
    assertEquals([row("odp_profile_links")["active"], row("listings")["status"]], [false, "off"]);
  });
});

Deno.test(
  "a profile that was hidden here alone, by an assistant, stays hidden until it is shown here",
  async () => {
    await inWorld(async ({ scheduled, ask, row }) => {
      // the assistant's hide_profile where the record could not follow (odp-managed/assistant-change.ts)
      row("listings")["status"] = "off";
      await scheduled();
      await ask("refreshOwner");
      assertEquals(row("listings")["status"], "off");
      // turn_back_on, by the member or their assistant
      row("listings")["status"] = "on";
      await scheduled();
      assertEquals([row("odp_profile_links")["active"], row("listings")["status"]], [true, "on"]);
    });
  },
);

Deno.test("a profile that is hidden here while a refresh runs stays hidden", async () => {
  await inWorld(async ({ db, scheduled, row }) => {
    // asked for after the refresh has read the listing, and before it writes
    db.rpcs["odp_departed_keys"] = () => {
      row("listings")["status"] = "off";
      return [];
    };
    await scheduled();
    assertEquals([words(row), row("listings")["status"]], [ANNA, "off"]);
  });
});

Deno.test("a profile whose record is gone or unreadable is still emptied", async () => {
  for (const spoil of [
    (own: ReturnType<typeof records>) => (own.profile = null),
    (own: ReturnType<typeof records>) => (own.listing = null),
    (own: ReturnType<typeof records>) => (own.listing!["timing"] = { kind: "someday" }),
    (own: ReturnType<typeof records>) => delete own.listing!["status"],
  ])
    await inWorld(async ({ records, scheduled, row }) => {
      spoil(records);
      await scheduled();
      assertEquals(row("households")["display_name"], "Removed profile");
      assertEquals(row("odp_profile_links")["active"], false);
    });
});

// The same small world, for what others are told about a picture.
Deno.test(
  "others get a neutral picture text with the name they already see, never the member's own",
  async () => {
    await inWorld(async ({ db, records: space, ask, row }) => {
      const picture = {
        $type: "blob",
        ref: { $link: "bafkreie7q3iidccmpvszul7kudcvvuavuo7u6gzlbobczuk5nqk3b4akba" },
        mimeType: "image/webp",
        size: 1000,
      };
      space.profile!["displayName"] = "Anna, write to anna@test.invalid";
      space.profile!["images"] = [{ image: picture, kind: "photo", alt: "My number is 0123" }];
      let owner = false;
      db.rpcs["my_visible_odp_owner_media"] = () => ({
        did: DID,
        space_uri: SPACE,
        is_owner: owner,
        source_home: null,
      });
      db.rpcs["gate_owner_pictures"] = (args) =>
        (args["p_items"] as { cid: string }[]).map((item) => ({
          cid: item.cid,
          visible: true,
          not_shown: null,
        }));
      row("households")["display_name"] = "Anna";
      const manifest = () => ask("ownerMedia", { householdId: "hh_anna" });
      assertEquals(await manifest(), {
        images: [{ index: 0, alt: "Picture 1 of Anna" }],
        videos: [],
      });
      owner = true;
      assertEquals(await manifest(), {
        images: [{ index: 0, alt: "My number is 0123" }],
        videos: [],
      });
    });
  },
);

Deno.test(
  "no call to a home waits without end or follows a redirect, the older sharing path included",
  async () => {
    await inWorld(async ({ db, ask, row, calls }) => {
      const part = (value: Value) =>
        btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
      const now = Math.floor(Date.now() / 1000);
      const delegationToken = `${part({ alg: "ES256" })}.${part({ iss: DID, sub: SHARED, iat: now, exp: now + 60 })}.sig`;
      // linked in the shared Space, as before each profile had its own
      row("odp_profile_links")["space_uri"] = null;
      db.rpcs["claim_member_odp_sync"] = () => true;
      db.rpcs["claim_member_odp_lease"] = () => "run";
      db.rpcs["finish_member_odp_lease"] = () => null;
      await ask("sync", { delegationToken });
      await ask("refreshOwn", { delegationToken });
      assertEquals(calls.filter((call) => call.name === "authorizeSpaceSync").length, 2);
      assertEquals(
        calls.filter((call) => !call.bounded),
        [],
      );
    });
  },
);

Deno.test(
  "a home that takes no more requests for now empties nothing, and the member is told so",
  async () => {
    await inWorld(async ({ db, ask, scheduled, row, calls, home }) => {
      await scheduled();
      // the member's home gets its key with every request
      assertEquals([...new Set(calls.map((call) => call.key))], [RATE_LIMIT_KEY]);
      // and nobody else hears of it
      const listed = JSON.stringify(await ask("accountHomes"));
      assertEquals([listed.includes("Test home"), listed.includes(RATE_LIMIT_KEY)], [true, false]);
      const before = words(row);
      db.rpcs["my_visible_odp_owner_media"] = () => ({
        did: DID,
        space_uri: SPACE,
        is_owner: false,
        source_home: null,
      });
      home.refuses = 429;
      const busy = {
        code: "too_many_requests",
        error: "Too many requests right now. Try again in a few minutes.",
      };
      assertEquals(await ask("ownerMedia", { householdId: "hh_anna" }), busy);
      assertEquals(await ask("refreshOwner"), busy);
      assertEquals(words(row), before);
      assertEquals(row("odp_profile_links")["active"], true);
    });
  },
);
