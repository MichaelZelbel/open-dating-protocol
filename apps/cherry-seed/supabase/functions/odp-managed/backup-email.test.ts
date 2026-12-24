// The backup home gets the member's confirmed address, an older or a refusing one changes nothing,
// and removing a backup takes it off the chat Space before anything else.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert";
import { P256Keypair } from "@atproto/crypto";
import { withHome } from "../_shared/owner-spaces.ts";
import { enrollBackup, withdrawBackup, type BackupContext } from "./backup-adapter.ts";
import { keepBackupEmail } from "./backup-email.ts";

type Value = Record<string, unknown>;
const DID = "did:plc:annaaaaaaaaaaaaaaaaaaaaa";
const EMAIL = "anna@test.invalid";
const BACKUP = { id: "backup-1", name: "Backup", pdsUrl: "https://pds.backup.test", accounts: "https://accounts.backup.test", standbyToken: "t".repeat(40) };
const READER = `${BACKUP.accounts}/v1/standby/client-metadata.json`;
const OWN = "https://accounts.home.test/v1/apps/cherishly/client-metadata.json";
const HOME = { id: "home", pdsUrl: "https://pds.home.test", accounts: "https://accounts.home.test", sharedSpace: "", appId: "cherishly", clientId: OWN };
const no = (status: number, error: string) => Response.json({ error, message: error }, { status });

async function at(answer: (call: string, body: Value) => Response, run: (calls: [string, Value][]) => Promise<void>) {
  const calls: [string, Value][] = [];
  const logs: string[] = [];
  const kept = { fetch: globalThis.fetch, warn: console.warn, error: console.error };
  console.warn = console.error = (...words: unknown[]) => { logs.push(words.map(String).join(" ")); };
  globalThis.fetch = ((input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) as Value : Object.fromEntries(url.searchParams);
    const call = `${init?.method ?? "GET"} ${url.host}${url.pathname.replace("/xrpc/com.atproto.space.", " ").replace("/v1/standby", " ")}`;
    calls.push([call, body]);
    return Promise.resolve(answer(call, body));
  }) as typeof fetch;
  try { await withHome(HOME, () => run(calls)); }
  finally { globalThis.fetch = kept.fetch; console.warn = kept.warn; console.error = kept.error; }
  assert(!logs.join().includes("anna@"), "the address is in a log line");
}

const context = async (more: Partial<BackupContext> = {}): Promise<BackupContext> =>
  ({ did: DID, token: "session", state: {}, recovery: await P256Keypair.create({ exportable: true }), save: () => Promise.resolve(), ...more });

/** What the database remembers about the address (backup_email, note_backup_email). */
const admin = (due: string | null, notes: Value[]) => ({ rpc: (fn: string, args: Value) => {
  if (fn === "note_backup_email") notes.push(args);
  return Promise.resolve({ data: fn === "backup_email" ? due : null, error: null });
} }) as never;

Deno.test("the address goes with the start of a copy; a home that does not take it still makes the copy", async () => {
  const start = (taken: boolean) => (call: string, body: Value) => {
    if (call.endsWith(`/enrollments/${DID}`)) return no(404, "NotFound");
    if (call.endsWith("getSpace")) return Response.json({ policy: { $type: "com.atproto.memberspace.policy", publicRead: true, publicWrite: false, allowedApps: [OWN] } });
    if (call.endsWith("/v1/apps")) return Response.json({ apps: [{ id: "cherishly", name: "Cherishly", clientId: OWN }] });
    if (call.endsWith("/data")) return Response.json({ rotationKeys: ["did:key:home"] });
    // the test ends with this answer: what follows is the enrolment as it was before
    if (call.endsWith("/enrollments/begin")) return !taken && "memberEmail" in body ? no(400, "BadRequest") : no(503, "TestEndsHere");
    throw new Error(`unexpected call ${call}`);
  };
  const begins = (calls: [string, Value][]) => calls.filter(([call]) => call.endsWith("/begin")).map(([, body]) => body.memberEmail);
  await at(start(true), async (calls) => {
    await assertRejects(async () => await enrollBackup(await context({ email: EMAIL }), BACKUP));
    assertEquals(begins(calls), [EMAIL]);
  });
  await at(start(false), async (calls) => {
    await assertRejects(async () => await enrollBackup(await context({ email: EMAIL }), BACKUP));
    assertEquals(begins(calls), [EMAIL, undefined]);
  });
  await at(start(true), async (calls) => {
    await assertRejects(async () => await enrollBackup(await context({ email: null }), BACKUP));
    assertEquals(begins(calls), [undefined]);
  });
});

Deno.test("a backup that exists already gets the address once, and an older service breaks nothing", async () => {
  const status = { did: DID, status: "active", lastSyncedAt: 1 };
  const cases: [string, Response, boolean][] = [
    ["a service that keeps it", Response.json({ ...status, memberEmail: true }), true],
    ["an older one that refuses the call", no(400, "BadRequest"), false],
    ["an older one that ignores the field", Response.json(status), false],
  ];
  for (const [what, response, kept] of cases) {
    const notes: Value[] = [];
    await at(() => response, async (calls) => {
      await keepBackupEmail(admin(EMAIL, notes), "user", DID, BACKUP);
      assertEquals(calls, [[`PUT accounts.backup.test /enrollments/${DID}/settings`, { memberEmail: EMAIL }]], what);
    });
    assertEquals(notes, [{ p_user: "user", p_home: "backup-1", p_email: EMAIL, p_kept: kept }], what);
  }
  await at(() => no(500, "no"), async (calls) => {
    await keepBackupEmail(admin(null, []), "user", DID, BACKUP);
    assertEquals(calls, [], "nothing to send, nobody asked");
    await keepBackupEmail({ rpc: () => Promise.reject(new Error(EMAIL)) } as never, "user", DID, BACKUP);
  });
});

Deno.test("removing the backup takes it off the chat Space first, then off the profile, then has the copy deleted", async () => {
  const names = (reader: string[]) => ({ $type: "com.atproto.memberspace.policy", publicRead: reader.length > 0, publicWrite: false, allowedApps: reader });
  const policies: Record<string, Value> = { chatSpace: names([READER]), datingSpace: names([READER, OWN]) };
  const slot = { deliveryPublic: {}, deliveryPrivate: {}, clientId: READER };
  await at((call, body) => {
    const kind = String(body.space ?? "").includes(".chatSpace/") ? "chatSpace" : "datingSpace";
    if (call.endsWith("getSpace")) return Response.json({ policy: policies[kind] });
    if (call.endsWith("updateSpace")) { policies[kind] = body.policy as Value; return Response.json({}); }
    if (call.endsWith("/remove")) {
      assertEquals(policies, { chatSpace: names([]), datingSpace: names([OWN]) });
      return no(404, "NotFound");
    }
    throw new Error(`unexpected call ${call}`);
  }, async (calls) => {
    const ctx = await context({ state: { [BACKUP.id]: slot } });
    await withdrawBackup(ctx, BACKUP);
    assertEquals(ctx.state, {});
    const changes = calls.filter(([call]) => /updateSpace|remove/.test(call)).map(([call, body]) => String(body.space ?? call));
    assertEquals(changes.map((c) => c.includes("chatSpace") ? "chats" : c.includes("datingSpace") ? "profile" : "copy"), ["chats", "profile", "copy"]);
  });
  // a chat Space that does not let go stops the removal: nothing else is touched, and it can be tried again
  await at((call) => call.endsWith("getSpace") ? Response.json({ policy: names([READER]) }) : no(503, "Down"), async (calls) => {
    const ctx = await context({ state: { [BACKUP.id]: { ...slot, rotationKey: "did:key:backup" } } });
    await assertRejects(() => withdrawBackup(ctx, BACKUP));
    assertEquals([calls.length, Object.keys(ctx.state)], [2, [BACKUP.id]]);
  });
});
