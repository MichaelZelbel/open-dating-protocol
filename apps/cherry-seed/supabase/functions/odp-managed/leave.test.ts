// Leaving Cherishly and deleting everything (issue #333), against a home, its account service and a
// backup home that keep what they are told. Every step can fail once: nothing then says it is done, and
// asking again finishes it.
import { assert, assertEquals } from "jsr:@std/assert";
import { P256Keypair } from "@atproto/crypto";
import { handle, profileLease } from "./index.ts";

type Value = Record<string, unknown>;
const ID = "00000000-0000-4000-8000-000000000001";
const DID = "did:plc:leavingaaaaaaaaaaaaaaaaa";
const EMAIL = "member@example.invalid";
const PDS = "https://pds.home.test";
const ACCOUNTS = "https://accounts.home.test";
const BACKUP = "https://accounts.backup.test";
const US = `${ACCOUNTS}/v1/apps/cherishly/client-metadata.json`;
const OTHER = "https://accounts.home.test/v1/apps/other/client-metadata.json";
const READER = `${BACKUP}/v1/standby/client-metadata.json`;
const PROFILE = `at:space/${DID}/com.opendatingprotocol.datingSpace/profile`;
const CHATS = `at:space/${DID}/com.opendatingprotocol.chatSpace/chats`;
const SHARED = "at:space/did:plc:sharedaaaaaaaaaaaaaaaaaa/com.opendatingprotocol.datingSpace/main";
const INTIMATE = `at:space/${DID}/com.opendatingprotocol.intimateSpace/intimate-1`;
const json = (value: unknown, status = 200) => Response.json(value, { status });
const no = (status: number, error: string, message = error) => json({ error, message }, status);
const TOKENS = { accessJwt: "the-access-token-of-the-home", refreshJwt: "the-refresh-token-of-the-home" };
/** How the app asks today (account-call.ts). Tabs from before ask without the mark. */
const NOW = { handle: true };
const b64 = (value: Uint8Array) => btoa(String.fromCharCode(...value));

type Space = { allowedApps: string[]; publicRead?: boolean; records: string[] };
const fresh = () => ({
  leaving: { alone: true, account: "managed", waiting: 0 } as Value,
  shared: null as Value | null,
  address: EMAIL as string | null,
  link: { active: true, last_seen_at: "2026-12-23T10:00:00Z" } as Value | null,
  home: {
    spaces: {
      [PROFILE]: { allowedApps: [US, READER], records: ["profile", "listing"] },
      [CHATS]: { allowedApps: [READER], records: ["chat", "message"] },
      [SHARED]: { allowedApps: [], records: [] },
    } as Record<string, Space>,
    email: EMAIL, emailConfirmed: false, taken: [] as string[], signedIn: 0,
  },
  member: true, copy: true, backupKey: true, held: true, connected: false,
  authenticated: true, partner: false, deletionAllowed: true,
  row: null as Value | null,
  /** the call that fails the next time it is made */
  fails: "",
  /** what another request changes just before this call; `busy`: it still has the member's lease then */
  meanwhile: null as { call: string; busy?: boolean; change: () => void } | null,
  calls: [] as string[],
});
type World = ReturnType<typeof fresh>;
type Ask = (operation: string, details?: Value) => Promise<{ status: number; body: Value }>;

async function sealed(slot: boolean) {
  const recovery = await P256Keypair.create({ exportable: true });
  const key = await crypto.subtle.importKey("raw", new Uint8Array(32).fill(7), "AES-GCM", false, ["encrypt"]);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const secret = { password: "p", recoveryKey: b64(await recovery.export()), recoveryDid: recovery.did(),
    ...(slot ? { standby: { backup: { deliveryPublic: {}, deliveryPrivate: {}, rotationKey: "did:key:backup", clientId: READER } } } : {}) };
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, new TextEncoder().encode(JSON.stringify(secret))));
  return `${b64(nonce)}.${b64(data)}`;
}

/** The home's rules that matter here (packages/pds of the beta, deploy/authority-service, deploy/standby-service). */
function answer(world: World, call: string, body: Value): Response {
  const { home } = world;
  const space = home.spaces[String(body.space)];
  switch (call) {
    case "auth/v1/user": return world.authenticated
      ? json({ id: ID, email: EMAIL, email_confirmed_at: "2026-11-16T00:00:00Z" }) : no(401, "BadJwt");
    case "accounts": return json({ person_id: "p1", age: 30, adult_confirmed_at: "2026-11-16", consent_at: "2026-11-16" });
    case "people": return String(body.id).startsWith("neq.")
      ? json(world.partner ? [{ id: "p2" }] : []) : json({ household_id: "h1", joined: true });
    case "odp_connected_accounts": return json(world.connected ? [{ did: DID }] : []);
    case "odp_profile_links": return json(world.link && { household_id: "h1", did: DID, author_user_id: ID, space_uri: PROFILE,
      legacy_profile_uri: null, legacy_listing_uri: null, ...world.link });
    case "GET odp_managed_accounts": return json(world.row ? [world.row] : []);
    case "PATCH odp_managed_accounts": world.row = { ...world.row, ...body }; return json([]);
    case "POST odp_managed_accounts": world.row = { ...body, did: null }; return json(world.row);
    case "DELETE odp_managed_accounts": world.row = null; return json([]);
    case "rpc/leaving_of_member": return json(world.leaving);
    case "rpc/shared_account": return json(world.shared);
    case "rpc/hold_chat_copies": return json(world.held);
    case "rpc/begin_solo_account_deletion":
      assertEquals(body, { p_household_id: "h1" });
      return world.deletionAllowed ? json(true) : json({ hint: "profile_changed", message: "The profile changed." }, 400);
    case "rpc/backup_email": return json(world.address);
    case "rpc/suspend_intimate_space_settings":
    case "rpc/claim_odp_owner_migration": return json("claim");
    case "rpc/prepare_intimate_space_settings": return json({ owner_did: DID, legacy: null, pending_space_uri: null, cleanup_space_uris: [],
      tag_labels: null, profile_apps: null, source: world.connected ? { space_uri: INTIMATE, record_cid: "c", suspended: false } : null });
    case "rpc/clear_intimate_space_settings": case "rpc/release_intimate_space_write": case "rpc/finish_odp_owner_migration":
      return json(null);
    case "rpc/hide_odp_profile": case "rpc/inactivate_odp_profile": world.link = { active: false, last_seen_at: new Date().toISOString() }; return json(null);
    case "storage/v1/object/pictures":
      assertEquals(body.prefixes, ["h1/picture.webp"]);
      return json([]);
    case "rpc/delete_my_account": return json({ ok: true });

    case "home createSession":
      if (!world.row?.did) return no(401, "AuthenticationRequired");
      home.signedIn++;
      return json({ did: DID, ...TOKENS, email: home.email, emailConfirmed: home.emailConfirmed });
    case "home deleteSession": home.signedIn = 0; return new Response();
    case "home createAccount":
      return home.taken.includes(String(body.email)) ? no(400, "InvalidRequest", `Email already taken: ${body.email}`) : json({ did: DID });
    case "home updateEmail":
      if (home.taken.includes(String(body.email))) return no(400, "InvalidRequest", `This email address is already in use: ${body.email}`);
      home.email = String(body.email); home.emailConfirmed = false; return new Response();
    case "home getSpace": return space ? json({ policy: { $type: "com.atproto.memberspace.policy", publicRead: space.publicRead ?? true, publicWrite: false, allowedApps: space.allowedApps } }) : no(400, "SpaceNotFound");
    case "home updateSpace":
      if (!space) return no(400, "SpaceNotFound");
      space.allowedApps = (body.policy as Space).allowedApps;
      if ((body.policy as Space).publicRead === false) space.publicRead = false;
      return json({});
    case "home clearRecords": if (space) space.records = []; return json({});
    case "home deleteSpace":
      if (!space) return no(400, "SpaceNotFound");
      delete home.spaces[String(body.space)]; return json({});
    case "home listRecords": return json({ records: [] }); // no listing of our own beside the profile
    case "home getRecord": return no(400, "RecordNotFound");
    case "home deleteRecord": if (space) space.records = space.records.filter((name) => name !== "profile"); return json({});
    case "home getDelegationToken": return json({ token: "proof" });

    case "accounts v1/admit": world.member = true; return json({ ok: true });
    case "accounts v1/profile-directory": return json({ ok: true });
    case "accounts v1/invites": return json({ inviteCode: "i", pdsUrl: PDS });
    case "accounts v1/withdraw":
      if (!world.member) return json({ error: "This AT identity is not an active member" }, 409);
      if (home.spaces[SHARED].records.length) return json({ error: "Delete all dating Space records before withdrawing" }, 409);
      world.member = false; return json({ ok: true });
    case "identity data": return json({ rotationKeys: ["did:key:home"] });
    case `backup enrollments/${DID}/remove`:
      if ([PROFILE, CHATS].some((uri) => home.spaces[uri]?.allowedApps.includes(READER))) return no(409, "StillAllowedReader");
      // the receipt has its own test; "nothing here" is how a copy that is gone answers
      world.copy = false; return no(404, "NotFound");
  }
  throw new Error(`Unexpected request: ${call}`);
}

function nameOf(url: URL, method: string): string {
  const path = url.pathname.replace(/^\/(rest\/v1\/)?/, "");
  if (url.origin === PDS) return `home ${path.split(".").at(-1)}`;
  if (url.origin === ACCOUNTS) return `accounts ${path}`;
  if (url.origin === BACKUP) return `backup ${path.replace("v1/standby/", "")}`;
  if (url.hostname === "plc.directory") return "identity data";
  return path === "odp_managed_accounts" ? `${method} ${path}` : path;
}

async function inWorld(change: (world: World) => void, run: (ask: Ask, world: World) => Promise<void>) {
  const world = fresh();
  world.row = { user_id: ID, did: DID, handle: "c-x.home.test", encrypted_secret: await sealed(true), home: "home", backup_home: "backup",
    backup_enabled: true, backup_enrolled_at: "2026-12-01", directory_pending: false, sharing_mode: "cherishly-only",
    sharing_app_ids: ["cherishly"], sharing_client_ids: [US], own_password_at: null };
  change(world);
  const kept = { fetch: globalThis.fetch, error: console.error, warn: console.warn };
  const jwk = { ...await crypto.subtle.exportKey("jwk", (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])).privateKey), kid: "k" };
  const env: Record<string, string> = {
    SUPABASE_URL: "https://supabase.test", SUPABASE_PUBLISHABLE_KEYS: '{"default":"public"}', SUPABASE_SECRET_KEYS: '{"default":"service"}',
    ODP_MANAGED_ENCRYPTION_KEY: b64(new Uint8Array(32).fill(7)),
    ODP_HOMES: JSON.stringify({ primary: "home", defaultBackup: "backup", homes: [
      { id: "home", name: "Test Home", pdsUrl: PDS, accountsUrl: ACCOUNTS, spaceUri: SHARED, handleDomain: "home.test", backup: false, appJwk: jwk },
      { id: "backup", name: "Test Backup", pdsUrl: "https://pds.backup.test", accountsUrl: BACKUP, spaceUri: SHARED.replace("main", "backup"),
        handleDomain: "backup.test", backup: true, appJwk: jwk, standbyToken: "t".repeat(40) }] }),
  };
  const before = Object.keys(env).map((name) => [name, Deno.env.get(name)] as const);
  for (const [name, value] of Object.entries(env)) Deno.env.set(name, value);
  const logs: string[] = [];
  console.error = console.warn = (...words: unknown[]) => { logs.push(words.map(String).join(" ")); };
  globalThis.fetch = async (input, init) => {
    const request = new Request(input as RequestInfo, init);
    const url = new URL(request.url);
    const call = nameOf(url, request.method);
    const body = request.method === "GET" ? Object.fromEntries(url.searchParams) : await request.json().catch(() => ({})) as Value;
    if (call === "storage/v1/object/pictures" || call === "rpc/delete_my_account" || call === "rpc/begin_solo_account_deletion")
      assertEquals(request.headers.get("authorization"), "Bearer session");
    world.calls.push(call);
    if (world.fails === call) { world.fails = ""; return no(503, "InternalServerError"); }
    if (world.meanwhile?.call === call) {
      const { busy, change } = world.meanwhile;
      world.meanwhile = null;
      change();
      if (busy) return json(null);
    }
    return answer(world, call, body);
  };
  try {
    await run(async (operation, details = {}) => {
      const response = await handle(new Request("https://supabase.test/functions/v1/odp-managed", {
        method: "POST", headers: { authorization: "Bearer session" }, body: JSON.stringify({ operation, ...details }) }));
      const text = await response.text();
      // whatever a test here asks: the account's token never leaves the server
      for (const secret of [...Object.keys(TOKENS), ...Object.values(TOKENS)]) assert(!text.includes(secret), `${operation} answers with ${secret}`);
      return { status: response.status, body: JSON.parse(text) };
    }, world);
  } finally {
    globalThis.fetch = kept.fetch; console.error = kept.error; console.warn = kept.warn;
    for (const [name, value] of before) { if (value === undefined) Deno.env.delete(name); else Deno.env.set(name, value); }
  }
  assert(!logs.join().includes(EMAIL), "the address is in a log line");
}
const unchanged = (world: World) => {
  assertEquals(world.home.spaces, fresh().home.spaces);
  assertEquals([world.member, world.copy, world.link?.active], [true, true, true]);
};
/** What stays in the member's own account after leaving. */
const profileAndChats = (world: World) => [world.home.spaces[PROFILE]?.records, world.home.spaces[CHATS]?.records];

Deno.test("before leaving the member hears the home's name and where the code goes; nothing is changed", async () => {
  await inWorld(() => {}, async (ask, world) => {
    assertEquals(await ask("leave-look"), { status: 200, body: { ok: true, alone: true, account: "managed", waiting: 0,
      home: "Test Home", email: EMAIL, elsewhere: false, reason: null } });
    unchanged(world);
  });
  await inWorld((w) => { w.home.spaces[PROFILE].allowedApps.push(OTHER); }, async (ask) => {
    assertEquals((await ask("leave-look")).body.elsewhere, true);
  });
  // an address of long ago, or an invented one: the home gets the one they sign in with
  await inWorld((w) => { w.home.email = "old@example.invalid"; }, async (ask, world) => {
    assertEquals((await ask("leave-look")).body.email, EMAIL);
    assertEquals(world.home.email, EMAIL);
  });
  // one they confirmed at the home themselves is theirs to keep
  await inWorld((w) => { w.home.email = "mine@example.invalid"; w.home.emailConfirmed = true; w.address = null; }, async (ask, world) => {
    assertEquals([(await ask("leave-look")).body.email, world.home.email], ["mine@example.invalid", "mine@example.invalid"]);
  });
});

Deno.test("nobody leaves who could not get in afterwards, or whose messages are not all in the account", async () => {
  const cases: [(world: World) => void, string, string][] = [
    [(w) => { w.address = null; w.home.email = "nobody@telegram.invalid"; }, "no_email", "no_email"],
    [(w) => { w.home.email = "old@example.invalid"; w.home.taken = [EMAIL]; }, "address_taken", "address_taken"],
    [(w) => { w.leaving.waiting = 2; }, "copies_waiting", "copies_waiting"],
  ];
  for (const [change, reason, code] of cases) {
    await inWorld(change, async (ask, world) => {
      assertEquals((await ask("leave-look")).body.reason, reason);
      const refused = await ask("leave");
      assertEquals([refused.status, refused.body.code], [409, code]);
      unchanged(world);
    });
  }
  for (const leaving of [{ alone: false, account: "managed" }, { alone: true, account: "someone_else" }, { alone: true, account: null }]) {
    await inWorld((w) => { w.leaving = { ...leaving, waiting: 0 }; }, async (ask, world) => {
      assertEquals((await ask("leave-look")).body, { ok: true, ...leaving, waiting: 0 });
      assertEquals((await ask("leave")).body.code, "no_own_account");
      unchanged(world);
    });
  }
});

Deno.test("leaving keeps the profile and the chats, and takes Cherishly and the backup out of the account", async () => {
  await inWorld(() => {}, async (ask, world) => {
    assertEquals(await ask("leave"), { status: 200, body: { ok: true, did: DID } });
    assertEquals(profileAndChats(world), [["profile", "listing"], ["chat", "message"]]);
    assertEquals([world.home.spaces[PROFILE].allowedApps, world.home.spaces[CHATS].allowedApps], [[], []]);
    assertEquals([world.copy, world.member, world.link?.active], [false, false, false]);
    assertEquals([world.home.email, world.home.signedIn], [EMAIL, 0], "the code still goes to them, and our sign-in has ended");
  });
  // another app that shows the profile goes on with it, and the home still knows the profile for that app
  await inWorld((w) => { w.home.spaces[PROFILE].allowedApps.push(OTHER); }, async (ask, world) => {
    assertEquals((await ask("leave")).status, 200);
    assertEquals(world.home.spaces[PROFILE].allowedApps, [OTHER]);
    assertEquals([world.member, world.link?.active], [true, false]);
  });
});

Deno.test("deleting everything empties the profile and removes the chats and the backup copy", async () => {
  await inWorld((w) => { w.home.spaces[PROFILE].allowedApps.push(OTHER); w.home.spaces[SHARED].records.push("old"); }, async (ask, world) => {
    assertEquals(await ask("retire"), { status: 200, body: { ok: true, did: DID } });
    assertEquals(world.home.spaces, { [PROFILE]: { allowedApps: [US], records: [] }, [SHARED]: { allowedApps: [], records: [] } });
    assertEquals([world.copy, world.member, world.link?.active, world.home.signedIn], [false, false, false, 0]);
    assert(world.home.email.endsWith("@deleted.pds.home.test"), "the home forgets the address, so it can be used again");
  });
  await inWorld((w) => { w.held = false; }, async (ask, world) => {
    assertEquals([(await ask("retire")).body.code], ["try_again"]);
    unchanged(world);
  });
});

Deno.test("a backup copy that is made while another request waits for its turn is removed too", async () => {
  const delays = profileLease.delaysMs;
  profileLease.delaysMs = [1];
  const [before, enrolled] = [await sealed(false), await sealed(true)];
  try {
    for (const [operation, details] of [["set-backup", { enabled: false }], ["retire-sharing", {}], ["leave", {}], ["retire", {}]] as const) {
      await inWorld((w) => { w.copy = false; }, async (ask, world) => {
        // no copy anywhere when the request comes, and one when its turn comes
        world.row = { ...world.row, encrypted_secret: before, backup_enrolled_at: null };
        world.meanwhile = { call: "rpc/claim_odp_owner_migration", busy: true, change: () => {
          world.copy = true;
          world.row = { ...world.row, encrypted_secret: enrolled, backup_enrolled_at: "2026-12-28" };
        } };
        assertEquals((await ask(operation, details)).status, 200, operation);
        assertEquals([world.meanwhile, world.copy], [null, false], operation);
        assertEquals(world.home.spaces[PROFILE].allowedApps.includes(READER), false, operation);
      });
    }
  } finally { profileLease.delaysMs = delays; }
  // and the other way round: a page that opened the account before the profile was taken off makes no new copy
  await inWorld((w) => { w.copy = false; }, async (ask, world) => {
    world.row = { ...world.row, encrypted_secret: before, backup_enrolled_at: null };
    world.meanwhile = { call: "rpc/claim_odp_owner_migration", change: () => { world.link = { active: false, last_seen_at: new Date().toISOString() }; } };
    assertEquals((await ask("owner-session", NOW)).status, 200);
    assert(!world.calls.some((call) => call.startsWith("backup")), "a copy of a profile that was taken off");
  });
});

Deno.test("the edge task finishes deleting the login after the home and the old picture", async () => {
  const edge = globalThis as { EdgeRuntime?: { waitUntil: (work: Promise<unknown>) => void } };
  const previous = edge.EdgeRuntime;
  const held: Promise<unknown>[] = [];
  edge.EdgeRuntime = { waitUntil: (work) => { held.push(work); } };
  try {
    await inWorld(() => {}, async (ask, world) => {
      assertEquals(await ask("delete-everything", { householdId: "h1", personId: "p1" }), { status: 200, body: { ok: true } });
      assertEquals(held.length, 1);
      await held[0];
      assertEquals([world.copy, world.member, world.link?.active, world.home.spaces[CHATS]], [false, false, false, undefined]);
      assertEquals(world.calls.slice(-2), ["storage/v1/object/pictures", "rpc/delete_my_account"]);
    });
  } finally {
    if (previous) edge.EdgeRuntime = previous;
    else delete edge.EdgeRuntime;
  }
});

Deno.test("a deletion refuses a missing session, a stale profile, or an uncleared own home", async () => {
  const household = { householdId: "h1", personId: "p1" };
  await inWorld((w) => { w.authenticated = false; }, async (ask, world) => {
    assertEquals((await ask("delete-everything", household)).status, 401);
    assertEquals(world.calls, ["auth/v1/user"]);
  });
  await inWorld((w) => { w.partner = true; }, async (ask, world) => {
    assertEquals((await ask("delete-everything", household)).body.code, "profile_changed");
    unchanged(world);
    assert(!world.calls.includes("rpc/delete_my_account"));
  });
  await inWorld(() => {}, async (ask, world) => {
    assertEquals((await ask("delete-everything", { ...household, personId: "p2" })).body.code, "profile_changed");
    assertEquals(world.calls, ["auth/v1/user", "accounts"]);
  });
  await inWorld((w) => { w.connected = true; w.row = null; }, async (ask, world) => {
    assertEquals((await ask("delete-everything", household)).body.code, "no_permission");
    assert(!world.calls.includes("rpc/delete_my_account"));
    assert(!world.calls.includes("rpc/inactivate_odp_profile"));
    assertEquals((await ask("delete-everything", { ...household, clearedOwnDid: DID })).status, 200);
    assertEquals(world.calls.slice(-2), ["storage/v1/object/pictures", "rpc/delete_my_account"]);
    assert(!world.calls.includes("home createSession"));
  });
});

Deno.test("both solo retirement routes reserve the household before changing the home", async () => {
  for (const operation of ["delete-everything", "retire"]) {
    await inWorld((w) => { w.deletionAllowed = false; }, async (ask, world) => {
      const details = operation === "delete-everything" ? { householdId: "h1", personId: "p1" } : {};
      const result = await ask(operation, details);
      assertEquals([result.status, result.body.code], [409, "profile_changed"]);
      assertEquals(world.calls.at(-1), "rpc/begin_solo_account_deletion");
      assert(!world.calls.includes("rpc/suspend_intimate_space_settings"));
      assert(!world.calls.some((call) => call.startsWith("home ")));
      unchanged(world);
    });
  }
});

Deno.test("an outstanding backup keeps the local account available for another deletion attempt", async () => {
  await inWorld((w) => { w.fails = `backup enrollments/${DID}/remove`; }, async (ask, world) => {
    const household = { householdId: "h1", personId: "p1" };
    assertEquals((await ask("delete-everything", household)).body.code, "backup_left");
    assert(!world.calls.includes("storage/v1/object/pictures"));
    assert(!world.calls.includes("rpc/delete_my_account"));
    assertEquals((await ask("delete-everything", household)).status, 200);
    assertEquals(world.calls.slice(-2), ["storage/v1/object/pictures", "rpc/delete_my_account"]);
  });
});

Deno.test("picture and login failures can be retried after retirement hid the profile", async () => {
  for (const failedCall of ["storage/v1/object/pictures", "rpc/delete_my_account"]) {
    await inWorld((w) => { w.fails = failedCall; }, async (ask, world) => {
      const household = { householdId: "h1", personId: "p1" };
      const first = await ask("delete-everything", household);
      assertEquals(first.status, 503);
      assertEquals(world.link?.active, false);
      if (failedCall === "storage/v1/object/pictures") {
        assertEquals(first.body.code, "picture");
        assert(!world.calls.includes("rpc/delete_my_account"));
      }
      assertEquals(await ask("delete-everything", household), { status: 200, body: { ok: true } });
      assertEquals(world.calls.slice(-2), ["storage/v1/object/pictures", "rpc/delete_my_account"]);
    });
  }
  await inWorld((w) => { w.connected = true; w.row = null; w.fails = "rpc/delete_my_account"; }, async (ask, world) => {
    const household = { householdId: "h1", personId: "p1", clearedOwnDid: DID };
    assertEquals((await ask("delete-everything", household)).status, 503);
    assertEquals(world.link?.active, false);
    assertEquals(await ask("delete-everything", household), { status: 200, body: { ok: true } });
    assertEquals(world.calls.slice(-2), ["storage/v1/object/pictures", "rpc/delete_my_account"]);
  });
});

Deno.test("what stopped halfway never says it is done, and asking again finishes it", async () => {
  const steps = ["home createSession", "home getSpace", "home updateSpace", "identity data", `backup enrollments/${DID}/remove`,
    "accounts v1/withdraw", "off this app", "home clearRecords", "home getDelegationToken"];
  for (const named of steps) for (const operation of ["leave", "retire"]) {
    // who leaves may still stay, so their profile here is hidden and not emptied
    const step = named !== "off this app" ? named : operation === "leave" ? "rpc/hide_odp_profile" : "rpc/inactivate_odp_profile";
    await inWorld((w) => { w.fails = step; }, async (ask, world) => {
      const first = await ask(operation);
      assertEquals(first.body.ok, undefined, `${operation} said it was done although ${step} failed`);
      assertEquals(world.fails, "", `${operation} never came to ${step}`);
      if (step.startsWith("backup")) assertEquals(first.body.code, "backup_left");
      assertEquals((await ask(operation)).body.ok, true, `${operation} again after ${step} failed`);
      assertEquals([world.copy, world.member, world.link?.active], [false, false, false], `${operation} after ${step}`);
      assertEquals(profileAndChats(world), operation === "leave" ? [["profile", "listing"], ["chat", "message"]] : [[], undefined]);
    });
  }
  await inWorld((w) => { w.fails = "home deleteSpace"; }, async (ask, world) => {
    assertEquals((await ask("retire")).status, 503);
    assertEquals((await ask("retire")).body.ok, true);
    assertEquals(world.home.spaces[CHATS], undefined);
  });
  // all done at the home, but the login could not be deleted: the same choice again, or the other one
  for (const second of ["leave", "retire"]) await inWorld(() => {}, async (ask, world) => {
    assertEquals((await ask("leave")).body.ok, true);
    assertEquals((await ask(second)).body.ok, true, `leave, then ${second}`);
    assertEquals(profileAndChats(world), second === "leave" ? [["profile", "listing"], ["chat", "message"]] : [[], undefined]);
  });
});

Deno.test("somebody who stays after all gets their profile back in the app, but not while leaving may go on", async () => {
  await inWorld((w) => { w.home.spaces[PROFILE].allowedApps = [OTHER]; w.link = { active: false, last_seen_at: new Date().toISOString() }; }, async (ask, world) => {
    assertEquals((await ask("owner-session", NOW)).status, 409);
    assertEquals(world.home.spaces[PROFILE].allowedApps, [OTHER]);
    world.link = { active: false, last_seen_at: "2026-12-01T00:00:00Z" };
    world.row!.backup_enrolled_at = null;
    assertEquals((await ask("owner-session", NOW)).status, 200);
    assertEquals(world.home.spaces[PROFILE].allowedApps, [US, OTHER].sort());
    assert(!world.calls.some((call) => call.startsWith("backup")), "no new backup copy of a profile that was taken off");
  });
});

Deno.test("an account only its owner opens: the server forgets it, and says when the backup copy is still there", async () => {
  await inWorld((w) => { w.connected = true; w.leaving.account = "own"; w.row!.own_password_at = "2026-12-20"; }, async (ask, world) => {
    assertEquals((await ask("leave-look")).body, { ok: true, alone: true, account: "own", waiting: 0, did: DID, home: "Test Home",
      ownSpaces: [INTIMATE], readers: [READER] });
    // the account still names the backup: its home does not delete the copy yet
    assertEquals((await ask("leave")).body, { ok: true, did: DID, own: "own_account", ownSpaces: [INTIMATE], copyLeft: true });
    assertEquals(world.copy, true);
    // the browser took it off both lists
    for (const uri of [PROFILE, CHATS]) world.home.spaces[uri].allowedApps = [];
    assertEquals((await ask("retire")).body, { ok: true, did: DID, own: "own_account", ownSpaces: [INTIMATE], copyLeft: false });
    assertEquals([world.copy, world.link?.active], [false, false]);
    assert(!world.calls.some((call) => call.startsWith("home ")), "nothing is asked of the home without its owner");
  });
  await inWorld((w) => { w.connected = true; w.row = null; w.leaving = { alone: true, account: "own", waiting: 1 }; }, async (ask, world) => {
    assertEquals((await ask("leave")).body.code, "copies_waiting");
    assertEquals(world.link?.active, true);
  });
});

Deno.test("who leaves a shared profile cannot open its account afterwards", async () => {
  const stays = (world: World) => assertEquals(profileAndChats(world), [["profile", "listing"], ["chat", "message"]]);
  await inWorld((w) => { w.shared = { did: DID, email: "partner@example.invalid" }; }, async (ask, world) => {
    assertEquals((await ask("intimate-retire")).body, { ok: true });
    assertEquals(world.home.email, "partner@example.invalid");
    stays(world);
  });
  await inWorld((w) => { w.shared = { did: DID, email: "partner@example.invalid" }; w.home.taken = ["partner@example.invalid"]; }, async (ask, world) => {
    assertEquals((await ask("intimate-retire")).body, { ok: true });
    assert(world.home.email.endsWith("@deleted.pds.home.test"), "nobody can ask for a code");
    stays(world);
  });
  // nobody can go on with it: nothing stays in it
  await inWorld((w) => { w.shared = { did: DID, email: null }; }, async (ask, world) => {
    assertEquals((await ask("intimate-retire")).body, { ok: true });
    assertEquals([...profileAndChats(world), world.copy, world.link?.active], [[], undefined, false, true]);
  });
  // the account is somebody else's in this profile
  await inWorld(() => {}, async (ask, world) => {
    assertEquals((await ask("intimate-retire")).body, { ok: true });
    unchanged(world);
  });
});

Deno.test("who left and wants a new profile hears about the account they have", async () => {
  await inWorld((w) => { w.row = null; w.link = null; w.home.taken = [EMAIL]; }, async (ask, world) => {
    assertEquals(await ask("owner-session", NOW), { status: 409, body: { code: "address_taken",
      error: 'There is already an account with your email address at Test Home. To go on with it, choose "I already have a dating profile from another app".' } });
    assertEquals(world.row, null, "nothing is in the way of connecting it");
  });
});

Deno.test("no operation ever answers with the account's token, whatever is asked and however", async () => {
  const household = { householdId: "h1", personId: "p1" };
  const asks: [string, Value?][] = [["owner-session", NOW], ["owner-session"], ["session"], ["status"], ["home-settings"],
    ["set-backup", { enabled: false }], ["set-backup", { enabled: true }], ["profile-sharing"], ["set-profile-sharing", { mode: "cherishly-only", appIds: [] }],
    ["intimate-settings"], ["save-intimate-settings", { settings: { tags: [] } }], ["intimate-view", { personIds: ["p2"] }], ["intimate-retire"],
    ["leave-look"], ["leave"], ["retire-sharing"], ["retire"], ["delete-everything", household], ["export"], ["copy-chats"], ["migrate-owner", household],
    ["assistant-interests", { key: "k" }], ["assistant-intimate-settings", { key: "k" }], ["assistant-list-media", { key: "k" }], ["anything-else"], [""]];
  const good: string[] = [];
  // `ask` looks for the token in every answer
  for (const [operation, details] of asks)
    await inWorld(() => {}, async (ask) => { if ((await ask(operation, details)).status === 200) good.push(operation); });
  for (const operation of ["owner-session", "status", "home-settings", "leave-look", "leave", "retire", "delete-everything"])
    assert(good.includes(operation), `${operation} was not reached: ${good}`);
});

Deno.test("a tab from before the change is told to reload, gets no token, and nothing is signed in for it", async () => {
  // the code already loaded in such a tab shows the server's words for this code only
  const reload = { status: 409, body: { code: "address_taken", error: "Reload Cherishly to go on." } };
  await inWorld(() => {}, async (ask, world) => {
    assertEquals(await ask("owner-session"), reload);
    assertEquals(await ask("session"), reload);
    assert(!world.calls.some((call) => call.startsWith("home ")));
  });
});
