// Leaving Cherishly and deleting everything (issue #333), against a home, its account service and a
// backup home that keep what they are told. Every step can fail once: nothing then says it is done, and
// asking again finishes it.
import { assert, assertEquals } from "jsr:@std/assert";
import { P256Keypair } from "@atproto/crypto";
import { handle } from "./index.ts";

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
  row: null as Value | null,
  /** the call that fails the next time it is made */
  fails: "",
  calls: [] as string[],
});
type World = ReturnType<typeof fresh>;
type Ask = (operation: string) => Promise<{ status: number; body: Value }>;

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
    case "auth/v1/user": return json({ id: ID, email: EMAIL, email_confirmed_at: "2026-11-16T00:00:00Z" });
    case "accounts": return json({ person_id: "p1", age: 30, adult_confirmed_at: "2026-11-16", consent_at: "2026-11-16" });
    case "people": return json({ household_id: "h1", joined: true });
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
    case "rpc/backup_email": return json(world.address);
    case "rpc/suspend_intimate_space_settings":
    case "rpc/claim_odp_owner_migration": return json("claim");
    case "rpc/prepare_intimate_space_settings": return json({ owner_did: DID, legacy: null, pending_space_uri: null, cleanup_space_uris: [],
      tag_labels: null, profile_apps: null, source: world.connected ? { space_uri: INTIMATE, record_cid: "c", suspended: false } : null });
    case "rpc/clear_intimate_space_settings": case "rpc/release_intimate_space_write": case "rpc/finish_odp_owner_migration":
      return json(null);
    case "rpc/hide_odp_profile": case "rpc/inactivate_odp_profile": world.link = { active: false, last_seen_at: new Date().toISOString() }; return json(null);

    case "home createSession":
      if (!world.row?.did) return no(401, "AuthenticationRequired");
      home.signedIn++;
      return json({ did: DID, accessJwt: "access", refreshJwt: "refresh", email: home.email, emailConfirmed: home.emailConfirmed });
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
    case "home getDelegationToken": return json({ token: "proof" });

    case "accounts v1/admit": world.member = true; return json({ ok: true });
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
    world.calls.push(call);
    if (world.fails === call) { world.fails = ""; return no(503, "InternalServerError"); }
    return answer(world, call, body);
  };
  try {
    await run(async (operation) => {
      const response = await handle(new Request("https://supabase.test/functions/v1/odp-managed", {
        method: "POST", headers: { authorization: "Bearer session" }, body: JSON.stringify({ operation }) }));
      return { status: response.status, body: await response.json() };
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
    assertEquals((await ask("owner-session")).status, 409);
    assertEquals(world.home.spaces[PROFILE].allowedApps, [OTHER]);
    world.link = { active: false, last_seen_at: "2026-12-01T00:00:00Z" };
    world.row!.backup_enrolled_at = null;
    assertEquals((await ask("owner-session")).status, 200);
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
    assertEquals(await ask("owner-session"), { status: 409, body: { code: "address_taken",
      error: 'There is already an account with your email address at Test Home. To go on with it, choose "I already have a dating profile from another app".' } });
    assertEquals(world.row, null, "nothing is in the way of connecting it");
  });
});
