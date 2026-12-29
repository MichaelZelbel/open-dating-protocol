import { assertEquals } from "jsr:@std/assert";
import { accountRetry, downloadToken, handle, homeSharingMode, profileLease, tokenUser } from "./index.ts";
import { canonicalPolicy, currentHome, ownerSpaceUri } from "../_shared/owner-spaces.ts";
import { EXPORT_LIMIT, RECENT_SIGN_IN } from "./recovery-export.ts";

const ID = "11111111-1111-4111-8111-111111111111";
const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { "content-type": "application/json" },
});
const b64url = (value: unknown) =>
  btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const SESSION_ID = "0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9";
/** A Cherishly session token whose session signed in `minutesAgo` minutes ago (Supabase's amr claim). */
const sessionToken = (minutesAgo: number) => `${b64url({ alg: "ES256" })}.${b64url({
  sub: ID, session_id: SESSION_ID, amr: [{ method: "otp", timestamp: Math.floor((Date.now() - minutesAgo * 60_000) / 1000) }],
})}.fixture-signature`;

Deno.test("Cherishly sign-in prepares one portable identity and recovers after a database timeout", async () => {
  const previousFetch = globalThis.fetch;
  const old = new Map<string, string | undefined>();
  const env: Record<string, string> = {
    SUPABASE_URL: "https://supabase.test",
    SUPABASE_PUBLISHABLE_KEYS: '{"default":"public-key"}',
    SUPABASE_SECRET_KEYS: '{"default":"service-key"}',
    ODP_MANAGED_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
  };
  for (const [name, value] of Object.entries(env)) { old.set(name, Deno.env.get(name)); Deno.env.set(name, value); }
  let row: Record<string, unknown> | null = null;
  let created = 0;
  let admitted = 0;
  let cleared = 0;
  let chatSpaces = 1;
  let withdrawn = 0;
  let createdEmail = "";
  let linkedHousehold = false;
  // A brand-new account has no household and no person row until its profile is saved.
  let personExists = false;
  let observedIdentifier = "";
  let failDidWrite = true;
  const partnerClient = "https://dating-partner.test/oauth/client.json";
  let policy: Record<string, unknown> | null = null;
  let createsSpace = 0;
  let currentOwned = false;
  let directory: Record<string, unknown> | null = null;
  /** how many more times the member's lease is found taken */
  let sharingLocked = 0;
  const leaseDelays = profileLease.delaysMs;
  profileLease.delaysMs = [1, 1];
  let nativeProfileExists = true;
  let inactivated = 0;
  let exportAllowed = true;
  let sessionFails = false;
  const exportAsks: unknown[] = [];
  const exportFinishes: unknown[] = [];
  const exportRefusals: unknown[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (url.hostname === "supabase.test") {
      if (url.pathname === "/rest/v1/rpc/suspend_intimate_space_settings") return json("claim-intimate");
      if (url.pathname === "/rest/v1/rpc/prepare_intimate_space_settings") return json({
        owner_did: row?.did ?? null, source: null, legacy: null, pending_space_uri: null, cleanup_space_uris: [],
        tag_labels: null, profile_apps: { sharing_mode: "cherishly-only", app_ids: ["cherishly"] },
      });
      if (url.pathname === "/rest/v1/rpc/clear_intimate_space_settings" ||
          url.pathname === "/rest/v1/rpc/release_intimate_space_write") return json(null);
      if (url.pathname === "/rest/v1/rpc/claim_odp_owner_migration") return json(sharingLocked-- > 0 ? null : "claim-1");
      if (url.pathname === "/rest/v1/rpc/finish_odp_owner_migration") return json(null);
      if (url.pathname === "/rest/v1/rpc/hold_chat_copies") return json(true);
      if (url.pathname === "/rest/v1/rpc/begin_solo_account_deletion") return json(true);
      if (url.pathname === "/rest/v1/rpc/inactivate_odp_profile") { inactivated++; return json(null); }
      if (url.pathname === "/rest/v1/rpc/claim_recovery_export") {
        exportAsks.push(JSON.parse(String(init?.body)));
        return json(exportAllowed ? 40 + exportAsks.length : null);
      }
      if (url.pathname === "/rest/v1/rpc/finish_recovery_export") {
        const finish = JSON.parse(String(init?.body));
        exportFinishes.push(finish);
        return json(finish.p_given === true);
      }
      if (url.pathname === "/rest/v1/rpc/log_recovery_export_refusal") {
        exportRefusals.push(JSON.parse(String(init?.body)));
        return json(null);
      }
      if (url.pathname === "/auth/v1/user") return json({ id: ID, email: "member@example.invalid",
        email_confirmed_at: "2026-11-16T00:00:00Z" });
      if (url.pathname === "/rest/v1/accounts") return json({ person_id: "person-1", age: 30,
        adult_confirmed_at: "2026-11-16T00:00:00Z", consent_at: "2026-11-16T00:00:00Z" });
      if (url.pathname === "/rest/v1/people") {
        if (!personExists) {
          // What PostgREST answers: .single() on no row is an error, .maybeSingle() gets an empty list.
          const asObject = new Headers(init?.headers).get("accept")?.includes("vnd.pgrst.object");
          return asObject ? json({ code: "PGRST116", message: "Cannot coerce the result to a single JSON object" }, 406) : json([]);
        }
        return json({ household_id: linkedHousehold ? "household-1" : null });
      }
      if (url.pathname === "/rest/v1/odp_profile_links") return json({ household_id: "household-1", did: DID, author_user_id: ID,
        space_uri: currentOwned ? ownerSpaceUri(DID) : null });
      if (url.pathname === "/rest/v1/odp_connected_accounts") return json([]);
      if (url.pathname === "/rest/v1/odp_managed_accounts") {
        if (method === "GET") return json(row);
        if (method === "POST") {
          row = JSON.parse(String(init?.body));
          return json(row);
        }
        if (method === "PATCH") {
          if (failDidWrite) { failDidWrite = false; return json({ message: "Database timeout" }, 503); }
          row = { ...row, ...JSON.parse(String(init?.body)) };
          return json([]);
        }
      }
    }
    if (url.hostname === "accounts.opendatingprotocol.com") {
      if (url.pathname === "/v1/invites") return json({ inviteCode: "test-invite", pdsUrl: "https://pds.opendatingprotocol.com" });
      if (url.pathname === "/v1/admit") { admitted++; return json({ ok: true }); }
      if (url.pathname === "/v1/withdraw") { withdrawn++; return json({ ok: true }); }
      if (url.pathname === "/v1/apps") return json({ apps: [
        { id: "cherishly", name: "Cherishly", clientId: currentHome().clientId },
        { id: "fixture", name: "Fixture partner", clientId: partnerClient },
      ] });
      if (url.pathname === "/v1/profile-directory") { directory = JSON.parse(String(init?.body)); return json({ ok: true }); }
    }
    if (url.hostname === "pds.opendatingprotocol.com") {
      if (url.pathname.endsWith("createAccount")) {
        createdEmail = JSON.parse(String(init?.body)).email;
        created++; return json({ did: DID });
      }
      if (url.pathname.endsWith("createSession")) {
        if (sessionFails) return json({ error: "InternalServerError" }, 500);
        observedIdentifier = JSON.parse(String(init?.body)).identifier;
        return created
        ? json({ did: DID, accessJwt: "short-lived-pds-token" })
        : json({ error: "AccountNotFound" }, 400);
      }
      if (url.pathname.endsWith("getDelegationToken")) return json({ token: "space-delegation" });
      if (url.pathname.endsWith("getSpace")) return policy ? json({ space: ownerSpaceUri(DID), policy }) : json({ error: "SpaceNotFound" }, 404);
      if (url.pathname.endsWith("createSpace")) {
        createsSpace++;
        policy = JSON.parse(String(init?.body)).policy;
        return json({ space: ownerSpaceUri(DID) });
      }
      if (url.pathname.endsWith("updateSpace")) { policy = JSON.parse(String(init?.body)).policy; return json({ ok: true }); }
      if (url.pathname.endsWith("getRecord")) {
        if (!nativeProfileExists) return json({ error: "RecordNotFound" }, 404);
        const collection = url.searchParams.get("collection");
        return json({ uri: `${ownerSpaceUri(DID)}/${DID}/${collection}/${url.searchParams.get("rkey")}`, value: { $type: collection } });
      }
      if (url.pathname.endsWith("listRecords")) return json({ records: [] });
      if (url.pathname.endsWith("deleteRecord")) { nativeProfileExists = false; return json({ ok: true }); }
      if (url.pathname.endsWith("clearRecords")) { cleared++; return json({ ok: true }); }
      if (url.pathname.endsWith("deleteSpace")) {
        assertEquals(JSON.parse(String(init?.body)), { space: `at:space/${DID}/com.opendatingprotocol.chatSpace/chats` });
        chatSpaces--; return json({});
      }
      if (url.pathname.endsWith("updateEmail")) return json({});
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  };
  try {
    const request = (operation = "owner-session", extra: Record<string, unknown> = { handle: true }) => new Request("https://supabase.test/functions/v1/odp-managed", {
      method: "POST", headers: { authorization: "Bearer cherishly-session" }, body: JSON.stringify({ operation, ...extra }),
    });
    const opened = { ok: true, did: DID, expiresIn: 600, spaceUri: ownerSpaceUri(DID), pdsUrl: "https://pds.opendatingprotocol.com" };
    const status = await handle(new Request("https://supabase.test/functions/v1/odp-managed", {
      method: "POST", headers: { authorization: "Bearer cherishly-session" }, body: JSON.stringify({ operation: "status" }),
    }));
    assertEquals(await status.json(), { managed: false, did: null });
    assertEquals(created, 0);
    const interrupted = await handle(request());
    assertEquals(interrupted.status, 503);
    const first = await handle(request());
    assertEquals(first.status, 200);
    const { handle: sealed, ...rest } = await first.json();
    assertEquals([rest, typeof sealed], [opened, "string"]);
    assertEquals(createsSpace, 1);
    assertEquals((policy as Record<string, unknown> | null)?.allowedApps, [currentHome().clientId]);
    const second = await handle(request());
    assertEquals(second.status, 200);
    assertEquals(created, 1);
    // the new account was assigned the configured primary home and default backup, with no question
    // with today's single public home there is no second home to hold a backup
    assertEquals([row?.["home"], row?.["backup_home"], row?.["backup_enabled"]], ["open-dating", null, true]);
    assertEquals(String(row?.["handle"]).endsWith(".pds.opendatingprotocol.com"), true);
    assertEquals(createdEmail, "member@example.invalid");
    assertEquals(admitted, 2);
    row = { ...(row ?? {}), handle: "existing.pds.opendatingprotocol.com" };
    personExists = true;
    linkedHousehold = true;
    currentOwned = true;
    const adopted = await handle(request());
    assertEquals(adopted.status, 200);
    assertEquals(observedIdentifier, DID, "a signed-in member is found by identity, never by a handle that a takeover changes");
    assertEquals(created, 1);
    assertEquals(createsSpace, 1);
    linkedHousehold = false;
    assertEquals(directory, null);
    const rejectedBeforePublication = await handle(request("set-profile-sharing", { mode: "all", appIds: [] }));
    assertEquals(rejectedBeforePublication.status, 409);
    currentOwned = true;
    linkedHousehold = true;
    sharingLocked = 3;
    const taken = await handle(request("set-profile-sharing", { mode: "all", appIds: [] }));
    assertEquals([taken.status, (await taken.json()).error], [409, "Your profile sharing is updating. Try again in a moment."]);
    assertEquals((policy as Record<string, unknown> | null)?.allowedApps, [currentHome().clientId]);
    assertEquals(directory, null);
    // two parts of one page ask at the same moment: the second waits for the first
    sharingLocked = 2;
    const read = await handle(request("profile-sharing"));
    assertEquals([read.status, (await read.json()).sharing.mode], [200, "cherishly-only"]);
    sharingLocked = 1;
    const switched = await handle(request("set-profile-sharing", { mode: "all", appIds: [] }));
    assertEquals(switched.status, 200);
    assertEquals((await switched.json()).sharing, { mode: "all", appIds: ["cherishly", "fixture"] });
    assertEquals((policy as Record<string, unknown> | null)?.allowedApps, [currentHome().clientId, partnerClient]);
    assertEquals(directory, { mode: "all", appIds: ["fixture"], delegationToken: "space-delegation" });
    const narrow = await handle(request("set-profile-sharing", { mode: "cherishly-only", appIds: [] }));
    assertEquals(narrow.status, 200);
    assertEquals((policy as Record<string, unknown> | null)?.allowedApps, [currentHome().clientId]);
    assertEquals(directory, { mode: "cherishly-only", appIds: [], delegationToken: "space-delegation" });
    // a tab from before 0.15.2
    assertEquals((await handle(request("session"))).status, 409);
    assertEquals((await handle(request("retire-sharing"))).status, 200);
    assertEquals(nativeProfileExists, false);
    assertEquals(inactivated, 1);
    assertEquals((await handle(request("set-profile-sharing", { mode: "all", appIds: [] }))).status, 409);
    const exportWith = (token: string) => handle(new Request("https://supabase.test/functions/v1/odp-managed", {
      method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ operation: "export" }),
    }));
    // a valid session is not enough: the recovery file needs a sign-in from the last ten minutes
    for (const token of ["cherishly-session", sessionToken(11), sessionToken(24 * 60)]) {
      const refused = await exportWith(token);
      assertEquals(refused.status, 403);
      assertEquals(await refused.json(), { code: "recent_sign_in", error: RECENT_SIGN_IN });
    }
    assertEquals(exportAsks, [], "a stale session is refused before anything is counted");
    // ...but every such ask is logged as refused, with its reason: that is what a stolen session asks
    assertEquals(exportRefusals, [
      { p_user_id: ID, p_session_id: null, p_reason: "sign_in_too_old" },
      { p_user_id: ID, p_session_id: SESSION_ID, p_reason: "sign_in_too_old" },
      { p_user_id: ID, p_session_id: SESSION_ID, p_reason: "sign_in_too_old" },
    ]);
    const exported = await exportWith(sessionToken(2));
    assertEquals(exported.status, 200);
    const recovery = await exported.json();
    assertEquals(recovery.did, DID);
    assertEquals(typeof recovery.recoveryKey, "string");
    assertEquals(exportAsks, [{ p_user_id: ID, p_session_id: SESSION_ID }]);
    assertEquals(exportFinishes, [{ p_ask_id: 41, p_given: true }], "counted as given once it was handed out");
    // when the identity cannot be opened, the ask is logged as failed and uses up none of the three
    sessionFails = true;
    const failed = await exportWith(sessionToken(2));
    assertEquals(failed.status, 503);
    assertEquals(exportFinishes.at(-1), { p_ask_id: 42, p_given: false });
    sessionFails = false;
    // the fourth in a day is refused, and hands out nothing
    exportAllowed = false;
    const limited = await exportWith(sessionToken(2));
    assertEquals(limited.status, 429);
    assertEquals(await limited.json(), { code: "export_limit", error: EXPORT_LIMIT });
    assertEquals(exportFinishes.length, 2, "a refused ask is not finished");
    exportAllowed = true;
    const settings = await (await handle(request("home-settings"))).json();
    assertEquals(settings.primary.id, "open-dating");
    assertEquals(settings.backup, { enabled: false, home: null, active: false, lastCopiedAt: null });
    assertEquals(settings.options, []);
    assertEquals((await handle(request("set-backup", { enabled: true, backupHome: "open-dating" }))).status, 400);
    assertEquals((await handle(request("set-backup", { enabled: true }))).status, 409);
    const retired = await handle(new Request("https://supabase.test/functions/v1/odp-managed", {
      method: "POST", headers: { authorization: "Bearer cherishly-session" }, body: JSON.stringify({ operation: "retire" }),
    }));
    assertEquals(retired.status, 200);
    assertEquals(cleared, 2);
    assertEquals(chatSpaces, 0);
    assertEquals(withdrawn, 1);
    assertEquals(typeof (row as Record<string, unknown> | null)?.["encrypted_secret"], "string");
    assertEquals(JSON.stringify(row).includes("short-lived-pds-token"), false);
  } finally {
    globalThis.fetch = previousFetch;
    profileLease.delaysMs = leaseDelays;
    for (const [name, value] of old) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
});

// A page load asks for a profile session several times at once. The home admits one request per member
// at a time and answers the rest "409 in progress"; that must delay a call, never fail it with a 503.
async function admissionRun(busyAnswers: number, refusal: { status: number; error: string } = { status: 409, error: "Admission is already in progress" },
  appIdSetting?: string) {
  const previousFetch = globalThis.fetch;
  const previousDelays = accountRetry.delaysMs;
  const previousBudget = accountRetry.budgetMs;
  accountRetry.delaysMs = [1, 1, 1];
  accountRetry.budgetMs = 5000;
  const old = new Map<string, string | undefined>();
  const env: Record<string, string> = {
    SUPABASE_URL: "https://supabase.test", SUPABASE_PUBLISHABLE_KEYS: '{"default":"public-key"}',
    SUPABASE_SECRET_KEYS: '{"default":"service-key"}',
    ODP_MANAGED_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
  };
  for (const [name, value] of Object.entries(env)) { old.set(name, Deno.env.get(name)); Deno.env.set(name, value); }
  if (appIdSetting) { old.set("ODP_APP_ID", Deno.env.get("ODP_APP_ID")); Deno.env.set("ODP_APP_ID", appIdSetting); }
  let admitCalls = 0;
  let tokens = 0;
  const clientHeaders: (string | null)[] = [];
  const seenTokens: string[] = [];
  const secret = await (async () => {
    const key = await crypto.subtle.importKey("raw", new Uint8Array(32).fill(7), "AES-GCM", false, ["encrypt"]);
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key,
      new TextEncoder().encode(JSON.stringify({ password: "p", recoveryKey: "k", recoveryDid: "did:key:z" }))));
    const b = (v: Uint8Array) => btoa(String.fromCharCode(...v));
    return `${b(nonce)}.${b(sealed)}`;
  })();
  const row = { user_id: ID, did: DID, handle: "c-x.pds.opendatingprotocol.com", encrypted_secret: secret, home: "open-dating",
    backup_home: null, backup_enabled: false, backup_enrolled_at: null, directory_pending: false,
    sharing_mode: "cherishly-only", sharing_app_ids: ["cherishly"], sharing_client_ids: [] };
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    if (url.hostname === "supabase.test") {
      if (url.pathname === "/auth/v1/user") return json({ id: ID, email: "member@example.invalid", email_confirmed_at: "2026-11-16T00:00:00Z" });
      if (url.pathname === "/rest/v1/accounts") return json({ person_id: "person-1", age: 30,
        adult_confirmed_at: "2026-11-16T00:00:00Z", consent_at: "2026-11-16T00:00:00Z" });
      if (url.pathname === "/rest/v1/people") return json({ household_id: null });
      if (url.pathname === "/rest/v1/odp_managed_accounts" && method === "GET") return json(row);
    }
    if (url.hostname === "accounts.opendatingprotocol.com" && url.pathname === "/v1/admit") {
      admitCalls++;
      clientHeaders.push(new Headers(init?.headers).get("x-odp-client"));
      seenTokens.push(JSON.parse(String(init?.body)).delegationToken);
      return admitCalls <= busyAnswers ? json({ error: refusal.error }, refusal.status) : json({ ok: true });
    }
    if (url.hostname === "pds.opendatingprotocol.com") {
      if (url.pathname.endsWith("createSession")) return json({ did: DID, accessJwt: "short-lived-pds-token" });
      if (url.pathname.endsWith("getDelegationToken")) return json({ token: `space-delegation-${++tokens}` });
      if (url.pathname.endsWith("getSpace")) return json({ space: ownerSpaceUri(DID), policy: canonicalPolicy() });
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  };
  try {
    const response = await handle(new Request("https://supabase.test/functions/v1/odp-managed", {
      method: "POST", headers: { authorization: "Bearer cherishly-session" }, body: JSON.stringify({ operation: "owner-session", handle: true }),
    }));
    return { status: response.status, admitCalls, body: await response.json(), seenTokens, clientHeaders };
  } finally {
    globalThis.fetch = previousFetch;
    accountRetry.delaysMs = previousDelays;
    accountRetry.budgetMs = previousBudget;
    for (const [name, value] of old) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
}

Deno.test("an admission already in progress for the member delays the call, asks again with a new token, then succeeds", async () => {
  const run = await admissionRun(3);
  assertEquals([run.status, run.admitCalls], [200, 4]);
  assertEquals(run.seenTokens, ["space-delegation-1", "space-delegation-2", "space-delegation-3", "space-delegation-4"]);
});

Deno.test("an admission that stays in progress answers try again (409 with a code), never a 503", async () => {
  const run = await admissionRun(99);
  assertEquals([run.status, run.admitCalls], [409, 4]);
  assertEquals(run.body.code, "try_again");
});

Deno.test("only the in-progress answer is waited out: other refusals fail at once", async () => {
  for (const refusal of [{ status: 500, error: "Admission is already in progress" }, { status: 409, error: "Delegation token has already been used" },
    { status: 409, error: "This account is linked to another AT identity" }]) {
    const run = await admissionRun(99, refusal);
    assertEquals([run.status, run.admitCalls], [503, 1], JSON.stringify(refusal));
  }
});

Deno.test("the production wait schedule is bounded", () => {
  assertEquals(accountRetry.delaysMs.reduce((a, b) => a + b, 0) <= accountRetry.budgetMs, true);
  assertEquals(accountRetry.budgetMs <= 15_000, true);
});

Deno.test("the home is told which app asks: cherishly by default, the configured app id otherwise", async () => {
  assertEquals((await admissionRun(0)).clientHeaders, ["cherishly"]);
  assertEquals((await admissionRun(0, undefined, "city-walks")).clientHeaders, ["city-walks"]);
});

Deno.test("the home is sent a mode it accepts: cherishly-only only for the app cherishly", () => {
  const old = Deno.env.get("ODP_APP_ID");
  try {
    Deno.env.delete("ODP_APP_ID");
    assertEquals(homeSharingMode("cherishly-only"), "cherishly-only");
    Deno.env.set("ODP_APP_ID", "city-walks");
    assertEquals(homeSharingMode("cherishly-only"), "home-only");
    assertEquals(homeSharingMode("all"), "all");
    assertEquals(homeSharingMode("selected"), "selected");
  } finally {
    if (old === undefined) Deno.env.delete("ODP_APP_ID"); else Deno.env.set("ODP_APP_ID", old);
  }
});

Deno.test("a download address is signed with its own key, never with the encryption key itself", async () => {
  const name = "ODP_MANAGED_ENCRYPTION_KEY";
  const saved = Deno.env.get(name);
  const raw = new Uint8Array(32).fill(7);
  Deno.env.set(name, btoa(String.fromCharCode(...raw)));
  try {
    const now = Date.now();
    const token = await downloadToken(ID, now);
    assertEquals(await tokenUser(token, now), ID);
    // it lives five minutes
    assertEquals(await tokenUser(token, now + 5 * 60_000 + 1), null);
    // an address signed the old way, with the encryption key as the HMAC key, no longer opens
    const payload = new TextEncoder().encode(JSON.stringify({ u: ID, e: now + 60_000, n: "old" }));
    const hmac = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", hmac, payload));
    const bytes = (value: Uint8Array) =>
      btoa(String.fromCharCode(...value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    assertEquals(await tokenUser(`${bytes(payload)}.${bytes(sig)}`, now), null);
    // and a tampered one does not either
    const [body, signature] = token.split(".");
    assertEquals(await tokenUser(`${body}x.${signature}`, now), null);
  } finally {
    if (saved === undefined) Deno.env.delete(name);
    else Deno.env.set(name, saved);
  }
});
