// What an assistant changes in a profile is still there after the next refresh (review of 0.15.2). Every
// refresh writes the record in the member's account over the database, so both must say the same. Here the
// two real functions, odp-managed and odp-bind, work on one made-up database and one made-up home.
import { assertEquals } from "jsr:@std/assert@1";
import { FakeSupabase } from "../../../tools/home-lab/fake-supabase.ts";
import { handle as bind } from "../odp-bind/index.ts";
import { canonicalPolicy, ownerSpaceUri } from "../_shared/owner-spaces.ts";
import { handle, profileLease } from "./index.ts";

type Value = Record<string, unknown>;
const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const ANNA = "00000000-0000-4000-8000-0000000000a1";
const BEN = "00000000-0000-4000-8000-0000000000b1";
const HOME = "https://pds.home.test";
/** The public home, which holds the shared Space whatever a member's own home is. */
const PUBLIC_HOME = "https://pds.opendatingprotocol.com";
const PROFILE = "com.opendatingprotocol.profile";
const LISTING = "com.opendatingprotocol.listing";
const TID = "3lzaaaaaaaaaa";
const SPACE = ownerSpaceUri(DID);
const SHARED = "at:space/did:plc:sharedaaaaaaaaaaaaaaaaaa/com.opendatingprotocol.datingSpace/main";
const WEBHOOK = "webhook-token-webhook-token";
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const json = (value: unknown, status = 200) => Response.json(value, { status });

/** What another app keeps in the same records: it must survive every change made here. */
const records = () => ({
  profile: {
    $type: PROFILE,
    kind: "couple",
    displayName: "Anna and Ben",
    about: "We bake bread.",
    homeBase: "Riga",
    signature: "of another app",
    people: [
      {
        memberKey: "anna",
        name: "Anna",
        age: 34,
        genders: [{ value: "Woman", since: "2020" }],
        boundaries: [],
        interests: [{ value: "baking" }],
        pronouns: "she/her",
      },
      {
        memberKey: "ben",
        name: "Ben",
        age: 36,
        genders: [{ value: "Man" }],
        boundaries: [],
        interests: [],
        favourite: "rye",
      },
    ],
  } as Value,
  listing: {
    $type: LISTING,
    createdBy: "https://cherishly.love",
    profile: `${SPACE}/${DID}/${PROFILE}/self`,
    headline: "Bread and worlds",
    note: "Say hello",
    meet: [{ value: "Man", weight: 2 }],
    coupleMix: [],
    openTo: [{ value: "dating" }],
    where: [{ value: "vrchat" }, { value: "in-person", note: "near the sea" }],
    city: "Riga",
    radiusKm: 20,
    boundaries: [],
    timing: { kind: "open" },
    status: "on",
    createdAt: "2026-12-01T00:00:00Z",
    colour: "of another app",
  } as Value,
});

class Refusal extends Error {
  constructor(
    public hint: string,
    message: string,
  ) {
    super(message);
  }
}

/** The five database functions, as far as this test needs them (0056). */
function databaseFunctions(db: FakeSupabase) {
  const listing = (id: unknown) => {
    const row = db.table("listings").find((item) => item["id"] === id);
    if (!row) throw new Refusal("not_found", `There is no listing ${id}.`);
    return row;
  };
  const answer = (row: Value) => {
    const { places, timing, ...rest } = row;
    const all = { ...rest, where: places, when: timing };
    return Object.fromEntries(Object.entries(all).filter(([, value]) => value != null));
  };
  const switched = (id: unknown, status: string) =>
    answer(Object.assign(listing(id), { status, last_confirmed_at: "now" }));
  return {
    edit_listing: ({ p_listing_id, p_listing }: Value) => {
      const row = listing(p_listing_id);
      const given = p_listing as Value;
      const headline = String(given.headline ?? "").trim();
      if (headline.length < 3) throw new Refusal("bad_input", "Give your profile a headline.");
      const places = given.where as string[];
      const here = places.includes("in_person");
      return answer(
        Object.assign(row, {
          meet: given.meet,
          couple_mix: given.couple_mix ?? [],
          open_to: given.open_to,
          places,
          city: here ? given.city : null,
          radius_km: here ? (given.radius_km ?? null) : null,
          other_vr: null,
          game: null,
          headline,
          note: String(given.note ?? "").trim(),
          boundaries: given.boundaries ?? [],
          timing: given.when,
          posted_via: "assistant",
          last_confirmed_at: "now",
        }),
      );
    },
    remove_listing: ({ p_listing_id }: Value) => switched(p_listing_id, "off"),
    turn_back_on: ({ p_listing_id }: Value) => switched(p_listing_id, "on"),
    update_profile: ({ p_genders, p_about, p_home_base }: Value) => {
      if (p_genders != null) db.table("people")[0]!["genders"] = p_genders;
      const household = db.table("households")[0]!;
      if (p_about != null) household["about"] = String(p_about).trim();
      if (p_home_base != null) household["home_base"] = String(p_home_base).trim() || null;
      return { ok: true };
    },
    update_partner: ({ p_person_id, p_name, p_age, p_genders }: Value) => {
      const row = db.table("people").find((item) => item["id"] === p_person_id);
      if (!row) throw new Refusal("not_found", "There is no such person on your account.");
      const other = row !== db.table("people")[0];
      if (p_name != null && other) row["name"] = String(p_name).trim();
      if (p_age != null && other) row["age"] = Number(p_age);
      if (p_genders != null) row["genders"] = p_genders;
      const names = db.table("people").map((item) => item["name"]);
      db.table("households")[0]!["display_name"] = names.join(" and ");
      return { ok: true };
    },
  } as Record<string, (args: Value) => unknown>;
}

type World = {
  db: FakeSupabase;
  records: ReturnType<typeof records>;
  /** the assistant of Anna, whose account keeps the profile, asks for a change; or that of Ben */
  change: (
    action: string,
    values: Value,
    who?: "anna" | "ben",
  ) => Promise<{ status: number; body: Value }>;
  /** the refresh that runs by itself */
  refreshed: () => Promise<void>;
  row: (table: string, at?: number) => Value;
  /** what the home does instead of its own work */
  home: { signIn?: () => Response; put?: () => Response; away?: boolean };
  /** the five functions, as they were called */
  ran: string[];
  /** somebody else holds the lease on the account */
  lease: { taken: boolean };
};

async function inWorld(run: (world: World) => Promise<void>) {
  const db = new FakeSupabase();
  const own = records();
  const home: World["home"] = {};
  const lease = { taken: false };
  const ran: string[] = [];
  const secret = new Uint8Array(32).fill(7);
  const nonce = new Uint8Array(12);
  const aes = await crypto.subtle.importKey("raw", secret, "AES-GCM", false, ["encrypt"]);
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce },
    aes,
    new TextEncoder().encode(
      JSON.stringify({ password: "sealed", recoveryKey: "k", recoveryDid: DID }),
    ),
  );
  for (const [id, name] of [
    [ANNA, "anna"],
    [BEN, "ben"],
  ] as const) {
    db.users.set(`session-${name}`, {
      id,
      email: `${name}@test.invalid`,
      email_confirmed_at: "2026-01-01T00:00:00Z",
    });
    db.table("accounts").push({
      user_id: id,
      person_id: `p_${name}`,
      age: 34,
      adult_confirmed_at: "2026-01-01",
      consent_at: "2026-01-01",
    });
    db.table("odp_member_links").push({
      person_id: `p_${name}`,
      household_id: "hh",
      member_key: name,
    });
  }
  db.table("odp_managed_accounts").push({
    user_id: ANNA,
    did: DID,
    handle: "anna.home.test",
    encrypted_secret: `${b64(nonce)}.${b64(new Uint8Array(sealed))}`,
    home: "lab",
  });
  db.table("households").push({
    id: "hh",
    kind: "couple",
    display_name: "Anna and Ben",
    about: "We bake bread.",
    home_base: "Riga",
  });
  const person = { household_id: "hh", boundaries: [], interests: [] };
  db.table("people").push(
    {
      ...person,
      id: "p_anna",
      position: 0,
      joined: true,
      name: "Anna",
      age: 34,
      genders: ["Woman"],
    },
    { ...person, id: "p_ben", position: 1, joined: false, name: "Ben", age: 36, genders: ["Man"] },
  );
  db.table("listings").push({
    id: "li",
    household_id: "hh",
    retired_at: null,
    status: "on",
    headline: "Bread and worlds",
    note: "Say hello",
    meet: ["Man"],
    couple_mix: [],
    open_to: ["dating"],
    places: ["vrchat", "in_person"],
    city: "Riga",
    radius_km: 20,
    other_vr: null,
    game: null,
    boundaries: [],
    timing: { kind: "open" },
    written_by: "p_anna",
    posted_via: "person",
    last_confirmed_at: "earlier",
  });
  db.table("odp_profile_links").push({
    household_id: "hh",
    did: DID,
    profile_uri: `${SPACE}/${DID}/${PROFILE}/self`,
    listing_uri: `${SPACE}/${DID}/${LISTING}/${TID}`,
    space_uri: SPACE,
    author_user_id: ANNA,
    active: true,
    source_home: null,
  });
  db.rpcs["hide_odp_profile"] = () => {
    db.table("odp_profile_links")[0]!["active"] = false;
    db.table("listings")[0]!["status"] = "off";
    return null;
  };
  db.rpcs["odp_departed_keys"] = () => [];
  db.rpcs["claim_odp_owner_migration"] = () => {
    if (lease.taken) return null;
    lease.taken = true;
    return "claim";
  };
  db.rpcs["finish_odp_owner_migration"] = () => {
    lease.taken = false;
    return null;
  };
  db.rpcs["claim_scheduled_odp_sync"] = () => ({ run_id: "run" });
  db.rpcs["finish_odp_sync"] = () => null;
  db.rpcs["finish_assistant_home_operation"] = () => null;
  db.rpcs["prepare_assistant_home_operation"] = ({ p_key, p_operation }) => {
    assertEquals(p_operation, "change");
    const name = String(p_key);
    return {
      user_id: name === "ben" ? BEN : ANNA,
      person_id: `p_${name}`,
      email: `${name}@test.invalid`,
      email_confirmed_at: "2026-01-01T00:00:00Z",
    };
  };
  const functions = databaseFunctions(db);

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
    ODP_MANAGED_ENCRYPTION_KEY: b64(secret),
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
        },
      ],
    }),
  };
  const before = Object.keys(env).map((name) => [name, Deno.env.get(name)] as const);
  for (const [name, value] of Object.entries(env)) Deno.env.set(name, value);
  const originalFetch = globalThis.fetch;
  const originalDelays = profileLease.delaysMs;
  profileLease.delaysMs = Array(40).fill(5);

  const atHome = async (request: Request, url: URL): Promise<Response> => {
    if (home.away) return json({ error: "Away" }, 503);
    const operation = url.pathname.split(".").at(-1)!;
    if (operation === "createSession")
      return home.signIn?.() ?? json({ did: DID, accessJwt: "anna-at-home" });
    if (operation === "getRepoStatus") return json({ did: DID, active: true });
    if (operation === "getSpace") return json({ space: SPACE, policy: canonicalPolicy() });
    if (operation === "authorizeSpaceSync") return json({ credential: "read" });
    if (operation === "listWriters") return json({ repos: [{ repo: DID }] });
    if (operation === "listRecords") {
      const profile = url.searchParams.get("collection") === PROFILE;
      const value = structuredClone(profile ? own.profile : own.listing);
      return json({ records: [{ rkey: profile ? "self" : TID, value }] });
    }
    assertEquals(request.headers.get("authorization"), "Bearer anna-at-home");
    const asked =
      request.method === "GET"
        ? Object.fromEntries(url.searchParams)
        : ((await request.json()) as Value);
    assertEquals([asked.space, asked.repo], [SPACE, DID]);
    const kind = asked.collection === PROFILE ? "profile" : "listing";
    assertEquals(asked.rkey, kind === "profile" ? "self" : TID);
    if (operation === "getRecord")
      return json({
        uri: `${SPACE}/${DID}/${asked.collection}/${asked.rkey}`,
        value: own[kind],
      });
    if (operation === "putRecord") {
      const refused = home.put?.();
      if (refused) return refused;
      own[kind] = asked.record as Value;
      return json({ ok: true });
    }
    throw new Error(`Unexpected request to the home: ${operation}`);
  };
  globalThis.fetch = async (input, init) => {
    const request = new Request(input as RequestInfo, init);
    const url = new URL(request.url);
    if (url.hostname === "plc.test")
      return json({
        id: DID,
        service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: HOME }],
      });
    if (url.origin === HOME || url.origin === PUBLIC_HOME) return await atHome(request, url);
    // the feed of the older, shared Space is not part of this
    if (url.hostname !== "supabase.test") return json({ error: "Away" }, 503);
    if (url.pathname === "/functions/v1/odp-bind") return await bind(request);
    if (url.pathname === "/auth/v1/admin/generate_link")
      return json({ hashed_token: ((await request.json()) as Value).email });
    if (url.pathname === "/auth/v1/verify") {
      const token = `session-${String(((await request.json()) as Value).token_hash).split("@")[0]}`;
      return json({
        user: db.users.get(token),
        access_token: token,
        refresh_token: "r",
        expires_in: 3600,
      });
    }
    if (url.pathname === "/auth/v1/logout") return new Response(null, { status: 204 });
    const name = url.pathname.split("/").at(-1)!;
    if (url.pathname.startsWith("/rest/v1/rpc/") && functions[name]) {
      const { p_key: _key, ...args } = (await request.json()) as Value;
      ran.push(name);
      try {
        return json(functions[name](args));
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        return json({ code: "P0001", message: error.message, hint: error.hint }, 400);
      }
    }
    return await db.handle(request);
  };
  try {
    await run({
      db,
      records: own,
      change: async (action, values, who = "anna") => {
        const response = await handle(
          new Request("https://supabase.test/functions/v1/odp-managed", {
            method: "POST",
            body: JSON.stringify({
              operation: "assistant-change",
              key: who,
              args: { action, values },
            }),
          }),
        );
        return { status: response.status, body: (await response.json()) as Value };
      },
      refreshed: async () => {
        const response = await bind(
          new Request("https://supabase.test/functions/v1/odp-bind", {
            method: "POST",
            headers: { authorization: `Bearer ${WEBHOOK}` },
            body: JSON.stringify({ operation: "scheduled" }),
          }),
        );
        assertEquals(response.status, 200, await response.text());
      },
      row: (table, at = 0) => db.table(table)[at]!,
      home,
      ran,
      lease,
    });
  } finally {
    globalThis.fetch = originalFetch;
    profileLease.delaysMs = originalDelays;
    for (const [name, value] of before) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
}

const people = (own: ReturnType<typeof records>) => own.profile["people"] as Value[];

Deno.test(
  "new words for the profile are in the member's record and survive a refresh",
  async () => {
    await inWorld(async ({ change, records: own, refreshed, row }) => {
      const answer = await change("edit_listing", {
        p_listing_id: "li",
        p_listing: { headline: "Rye and worlds", open_to: ["dating", "group_fun"] },
      });
      assertEquals(answer.status, 200);
      assertEquals((answer.body["value"] as Value)["headline"], "Rye and worlds");
      await refreshed();
      assertEquals(
        [row("listings")["headline"], row("listings")["open_to"], row("listings")["status"]],
        ["Rye and worlds", ["dating", "group_fun"], "on"],
      );
      // only what was named has changed, and what another app wrote is still there
      assertEquals(own.listing, {
        ...records().listing,
        headline: "Rye and worlds",
        openTo: [{ value: "dating" }, { value: "group-fun" }],
      });
    });
  },
);

Deno.test("a field the database takes away with a change leaves the record too", async () => {
  await inWorld(async ({ change, records: own, refreshed, row }) => {
    // no city without a meeting in person
    await change("edit_listing", { p_listing_id: "li", p_listing: { where: ["vrchat"] } });
    const { city: _city, radiusKm: _radius, ...rest } = records().listing;
    assertEquals(own.listing, { ...rest, where: [{ value: "vrchat" }] });
    await change("update_profile", { p_home_base: " " });
    await change("update_partner", { p_person_id: "p_ben", p_age: 0 });
    assertEquals(["homeBase" in own.profile, "age" in people(own)[1]!], [false, false]);
    await refreshed();
    assertEquals(
      [row("listings")["city"], row("households")["home_base"], row("people", 1)["age"]],
      [null, null, 0],
    );
  });
});

Deno.test(
  "the member's and the partner's details are in the record and survive a refresh",
  async () => {
    await inWorld(async ({ change, records: own, refreshed, row }) => {
      const mine = await change("update_profile", {
        p_about: "  We bake rye. ",
        p_genders: ["Woman", "Genderfluid"],
      });
      assertEquals([mine.status, mine.body], [200, { ok: true, value: { ok: true } }]);
      const theirs = await change("update_partner", {
        p_person_id: "p_ben",
        p_name: "Benno",
        p_age: 37,
      });
      assertEquals(theirs.status, 200);
      await refreshed();
      assertEquals(
        [row("households")["about"], row("households")["display_name"], row("people")["genders"]],
        ["We bake rye.", "Anna and Benno", ["Woman", "Genderfluid"]],
      );
      assertEquals([row("people", 1)["name"], row("people", 1)["age"]], ["Benno", 37]);
      const [anna, ben] = people(records());
      assertEquals(own.profile, {
        ...records().profile,
        about: "We bake rye.",
        displayName: "Anna and Benno",
        people: [
          { ...anna, genders: [{ value: "Woman", since: "2020" }, { value: "Genderfluid" }] },
          { ...ben, name: "Benno", age: 37 },
        ],
      });
    });
  },
);

Deno.test("hiding and showing are in the member's record and survive a refresh", async () => {
  await inWorld(async ({ change, records: own, refreshed, row }) => {
    const shown = () => [
      own.listing["status"],
      row("odp_profile_links")["active"],
      row("listings")["status"],
    ];
    assertEquals((await change("remove_listing", { p_listing_id: "li" })).status, 200);
    assertEquals(shown(), ["off", false, "off"]);
    // an edit of a hidden profile does not show it
    await change("edit_listing", { p_listing_id: "li", p_listing: { note: "Hello" } });
    await refreshed();
    assertEquals([...shown(), row("listings")["note"]], ["off", false, "off", "Hello"]);
    assertEquals((await change("turn_back_on", { p_listing_id: "li" })).status, 200);
    assertEquals(shown(), ["on", true, "on"]);
    await refreshed();
    assertEquals(shown(), ["on", true, "on"]);
    assertEquals(own.listing, { ...records().listing, note: "Hello" });
  });
});

Deno.test("a change the home refuses is an error, and nothing of it stays", async () => {
  await inWorld(async ({ change, records: own, refreshed, row, home, db }) => {
    const rows = () =>
      structuredClone([db.table("listings"), db.table("people"), db.table("households")]);
    const before = rows();
    home.put = () => json({ error: "InternalServerError" }, 500);
    for (const [action, values] of [
      ["edit_listing", { p_listing_id: "li", p_listing: { headline: "Rye", where: ["vrchat"] } }],
      ["update_profile", { p_about: "We bake rye.", p_genders: ["Man"], p_home_base: "" }],
      ["update_partner", { p_person_id: "p_ben", p_name: "Benno", p_age: 40 }],
    ] as const) {
      const { status, body } = await change(action, values);
      assertEquals(
        [action, status, body["error"]],
        [action, 503, "The profile home could not complete that action. Try again."],
      );
      assertEquals(rows(), before, action);
    }
    row("listings")["status"] = "off";
    own.listing["status"] = "off";
    assertEquals((await change("turn_back_on", { p_listing_id: "li" })).status, 503);
    assertEquals(row("listings")["status"], "off");
    // the home works again: the assistant's next try is the one that counts
    delete home.put;
    await refreshed();
    assertEquals((await change("update_profile", { p_about: "We bake rye." })).status, 200);
    assertEquals(own.profile["about"], "We bake rye.");
  });
});

Deno.test("an account that cannot be opened is said before anything changes", async () => {
  await inWorld(async ({ change, home, ran, lease, records: own }) => {
    home.away = true;
    assertEquals((await change("update_profile", { p_about: "Rye" })).status, 503);
    home.away = false;
    lease.taken = true;
    const busy = await change("update_profile", { p_about: "Rye" });
    assertEquals([busy.status, busy.body["code"]], [409, "try_again"]);
    // a person who is not in the record any more
    lease.taken = false;
    people(own).pop();
    const gone = await change("update_partner", { p_person_id: "p_ben", p_name: "Benno" });
    assertEquals(gone, {
      status: 409,
      body: {
        code: "profile_changed",
        error:
          "This profile has changed in its own account. Open it in Cherishly to refresh it, then try again.",
      },
    });
    assertEquals(ran, []);
  });
});

Deno.test(
  "what the database refuses reaches the assistant in its words, and not the record",
  async () => {
    await inWorld(async ({ change, records: own, ran }) => {
      assertEquals(
        await change("edit_listing", { p_listing_id: "li", p_listing: { headline: " " } }),
        { status: 400, body: { code: "bad_input", error: "Give your profile a headline." } },
      );
      assertEquals(
        (await change("update_partner", { p_person_id: "p_stranger", p_name: "X" })).body["code"],
        "not_found",
      );
      assertEquals(ran, ["edit_listing", "update_partner"]);
      // no other function of the database can be named
      for (const action of ["delete_my_account", "toString", ""])
        assertEquals((await change(action, {})).status, 400);
      assertEquals([ran.length, own], [2, records()]);
    });
  },
);

Deno.test("two changes at the same time are both kept", async () => {
  await inWorld(async ({ change, refreshed, row }) => {
    const answers = await Promise.all([
      change("edit_listing", { p_listing_id: "li", p_listing: { headline: "Rye and worlds" } }),
      change("edit_listing", { p_listing_id: "li", p_listing: { note: "Ask me" } }),
      change("update_profile", { p_about: "We bake rye." }),
      change("update_partner", { p_person_id: "p_ben", p_name: "Benno" }),
    ]);
    assertEquals(
      answers.map(({ status }) => status),
      [200, 200, 200, 200],
    );
    await refreshed();
    assertEquals(
      [
        row("listings")["headline"],
        row("listings")["note"],
        row("households")["about"],
        row("households")["display_name"],
      ],
      ["Rye and worlds", "Ask me", "We bake rye.", "Anna and Benno"],
    );
  });
});

Deno.test("without an account that keeps the profile, the database is all there is", async () => {
  await inWorld(async ({ change, db, ran, home, records: own, row }) => {
    db.table("odp_profile_links").length = 0;
    home.away = true;
    for (const [action, values] of [
      ["edit_listing", { p_listing_id: "li", p_listing: { headline: "Rye and worlds" } }],
      ["remove_listing", { p_listing_id: "li" }],
      ["turn_back_on", { p_listing_id: "li" }],
      ["update_profile", { p_about: "We bake rye." }],
      ["update_partner", { p_person_id: "p_ben", p_name: "Benno" }],
    ] as const)
      assertEquals((await change(action, values)).status, 200, action);
    assertEquals(ran.length, 5);
    assertEquals([row("listings")["headline"], own], ["Rye and worlds", records()]);
  });
});

const WORDS = [
  ["edit_listing", { p_listing_id: "li", p_listing: { headline: "Rye and worlds" } }],
  ["update_profile", { p_about: "We bake rye." }],
  ["update_partner", { p_person_id: "p_ben", p_name: "Benno" }],
] as const;
const HIDDEN_THERE = {
  status: 409,
  body: {
    code: "hidden_at_home",
    error:
      "This profile was hidden in the dating account that keeps it, so only the owner of that account can show it again, in Cherishly on their own device.",
  },
};

/** Nothing can be written into this account for this person: its words are refused, hiding holds. */
async function staysOut(
  world: World,
  who: "anna" | "ben",
  refusal: { code: string; error: string },
) {
  const { change, ran, refreshed, row, records: own } = world;
  for (const [action, values] of WORDS)
    assertEquals(await change(action, values, who), { status: 409, body: refusal }, action);
  assertEquals(ran, [], "nothing was changed here either");
  // hidden here alone, it stays hidden, and is shown again here alone
  assertEquals((await change("remove_listing", { p_listing_id: "li" }, who)).status, 200);
  await refreshed();
  assertEquals([row("listings")["status"], own.listing["status"]], ["off", "on"]);
  assertEquals((await change("turn_back_on", { p_listing_id: "li" }, who)).status, 200);
  await refreshed();
  assertEquals(row("listings")["status"], "on");
  // its owner hides it in the account: that is not the assistant's to undo
  own.listing["status"] = "off";
  if (who === "ben") await refreshed();
  ran.length = 0;
  assertEquals(await change("turn_back_on", { p_listing_id: "li" }, who), HIDDEN_THERE);
  assertEquals([ran, row("listings")["status"]], [[], "off"]);
}

Deno.test("an account of the member's own is left alone, and hiding still works", async () => {
  await inWorld(async (world) => {
    world.db.table("odp_managed_accounts").length = 0;
    world.db.table("odp_connected_accounts").push({ user_id: ANNA, did: DID });
    await staysOut(world, "anna", {
      code: "own_account",
      error:
        "This profile is kept in the owner's own dating account, so only they can change it, in Cherishly on their own device.",
    });
  });
});

Deno.test("so is one whose owner chose their own password", async () => {
  const refusal = {
    code: "own_password",
    error:
      "The owner chose their own password for this dating account, so they need to open Cherishly and allow it again before you can change the profile.",
  };
  await inWorld(async (world) => {
    world.db.table("odp_managed_accounts")[0]!["own_password_at"] = "2026-12-20T00:00:00Z";
    await staysOut(world, "anna", refusal);
  });
  // or the home tells it only now
  for (const [action, values] of [...WORDS, ["turn_back_on", { p_listing_id: "li" }] as const]) {
    await inWorld(async ({ change, home, ran, row }) => {
      home.signIn = () => json({ error: "AuthenticationRequired" }, 401);
      const answer = await change(action, values);
      if (action === "turn_back_on") assertEquals([answer.status, ran], [200, [action]]);
      else assertEquals([answer, ran], [{ status: 409, body: refusal }, []]);
      assertEquals(typeof row("odp_managed_accounts")["own_password_at"], "string");
    });
  }
});

Deno.test(
  "a profile in the partner's account is that partner's to change, and hiding still works",
  async () => {
    await inWorld(async (world) => {
      world.row("people", 1)["joined"] = true;
      await staysOut(world, "ben", {
        code: "partners_account",
        error:
          "This profile is kept in the account of the partner who made it, so only that partner can change it, in Cherishly or through an assistant of their own.",
      });
    });
  },
);

Deno.test("hiding works while the home is away, busy or refuses, and holds", async () => {
  for (const trouble of [
    ({ home }: World) => (home.away = true),
    ({ home }: World) => (home.put = () => json({ error: "InternalServerError" }, 500)),
    ({ home }: World) => (home.signIn = () => json({ error: "RateLimitExceeded" }, 429)),
    ({ lease }: World) => (lease.taken = true),
  ]) {
    await inWorld(async (world) => {
      trouble(world);
      const { change, row, home, lease, refreshed, records: own } = world;
      const answer = await change("remove_listing", { p_listing_id: "li" });
      assertEquals([answer.status, (answer.body["value"] as Value)["status"]], [200, "off"]);
      assertEquals([row("listings")["status"], own.listing["status"]], ["off", "on"]);
      for (const key of Object.keys(home)) delete home[key as keyof typeof home];
      lease.taken = false;
      await refreshed();
      assertEquals(row("listings")["status"], "off");
    });
  }
});

Deno.test(
  "another app signs with its own address, and leaves what other apps signed alone",
  async () => {
    const names = ["ODP_APP_ID", "ODP_APP_ORIGIN"];
    const before = names.map((name) => [name, Deno.env.get(name)] as const);
    Deno.env.set("ODP_APP_ID", "walks");
    Deno.env.set("ODP_APP_ORIGIN", "http://127.0.0.1:3000");
    const signedBy = (own: ReturnType<typeof records>) => own.listing["createdBy"];
    const edit = { p_listing_id: "li", p_listing: { headline: "Rye and worlds" } };
    try {
      await inWorld(async ({ change, records: own, refreshed, row }) => {
        // its database links to a listing it signed before it had an address of its own: that one stays shown
        await refreshed();
        assertEquals([row("listings")["status"], signedBy(own)], ["on", "https://cherishly.love"]);
        // and the next change gives it the right one
        assertEquals((await change("edit_listing", edit)).status, 200);
        assertEquals(signedBy(own), "http://127.0.0.1:3000");
        await refreshed();
        assertEquals(
          [row("listings")["status"], row("listings")["headline"]],
          ["on", "Rye and worlds"],
        );
      });
      await inWorld(async ({ change, records: own }) => {
        assertEquals((await change("remove_listing", { p_listing_id: "li" })).status, 200);
        assertEquals([own.listing["status"], signedBy(own)], ["off", "http://127.0.0.1:3000"]);
      });
      for (const [action, values] of [
        ["edit_listing", edit],
        ["remove_listing", { p_listing_id: "li" }],
      ] as const)
        await inWorld(async ({ change, records: own }) => {
          own.listing["createdBy"] = "https://other.example.org";
          const theirs = structuredClone(own.listing);
          await change(action, values);
          assertEquals(own.listing, theirs, action);
        });
    } finally {
      for (const [name, value] of before)
        if (value === undefined) Deno.env.delete(name);
        else Deno.env.set(name, value);
    }
  },
);
