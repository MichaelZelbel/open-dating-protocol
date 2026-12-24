// The writer of chat copies against a stand-in home and a stand-in waiting list. What goes on the
// real list, and who may take from it, is db/tests/63_chat_copies.sql; whose chats the server has to
// read, and what follows from it, is db/tests/67_block_first.sql.
import { assert, assertEquals } from "jsr:@std/assert";
import { giveChatsTo, writeChatCopies, type ChatCopy, type HomeCall } from "../_shared/chat-copies.ts";
import type { Home } from "../_shared/homes.ts";
import { pdsJson, withHome } from "../_shared/owner-spaces.ts";
import { answerCopyChats, runChatCopies, TryLater, type ChatCopyDeps } from "./chat-copies.ts";
import { handle } from "./index.ts";

type Value = Record<string, unknown>;
type Account = { user_id: string; did: string | null; home: string };
const KEY = "the-key-of-the-job";
const SECRET = "SSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS";
const MESSAGE = "com.opendatingprotocol.chatMessage";
const CHAT = "com.opendatingprotocol.chat";
const CHAT_KEY = "3lchatchatcha";
const reader = (id: string) => `https://accounts.${id}.test/v1/standby/client-metadata.json`;
const did = (name: string) => `did:plc:${name.padEnd(24, "a")}`;
const space = (owner: string) => `at:space/${owner}/com.opendatingprotocol.chatSpace/chats`;
const home = (id: string): Home => ({
  id, name: id, pdsUrl: `https://pds.${id}.test`, handleDomain: `${id}.test`, backup: false,
  endpoints: { id, pdsUrl: `https://pds.${id}.test`, accounts: `https://accounts.${id}.test`, sharedSpace: "", appId: "cherishly", clientId: "" },
});

const chat = (more: Value = {}, entry: Partial<ChatCopy> = {}): ChatCopy => ({
  id: crypto.randomUUID(), rev: 1, urgent: false, renewed: false, collection: CHAT, key: CHAT_KEY,
  record: { $type: CHAT, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", app: "Cherishly", kind: "dating", mine: SECRET, ...more },
  ...entry,
});
const message = (n: number, more: Value = {}): ChatCopy => ({
  id: crypto.randomUUID(), rev: 1, urgent: false, renewed: false, collection: MESSAGE, key: `3lmessage22${String(n).padStart(2, "2")}`,
  record: { $type: MESSAGE, chat: CHAT_KEY, mine: true, text: `private words ${n}`, createdAt: "2026-12-01T10:00:00.000Z", via: "person", ...more },
});

/** Homes as the pinned PDS behaves, with a way to make one fail. */
class Homes {
  spaces = new Map<string, { policy: Value; records: Map<string, Value> }>();
  calls: string[] = [];
  puts: string[] = [];
  signIns = 0;
  /** Answers a call instead of the home: a response, "dead" (no answer), "lost" (done, but no answer) */
  odd: (path: string, body: Value, url: URL) => Response | "dead" | "lost" | undefined = () => undefined;
  /** the token each account's session has now */
  token = "session-1";

  refuse = (status: number, error: string) => Response.json({ error, message: `${error}: ${SECRET} private words` }, { status });
  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const path = url.pathname.replace("/xrpc/", "");
    const body = init?.body ? JSON.parse(String(init.body)) as Value : Object.fromEntries(url.searchParams);
    this.calls.push(path.replace("com.atproto.space.", ""));
    const odd = this.odd(path, body, url);
    if (odd instanceof Response) return odd;
    if (odd === "dead") throw new TypeError("error sending request");
    const answer = this.answer(path, body, new Headers(init?.headers).get("authorization"));
    if (odd === "lost") throw new DOMException("The signal has been aborted", "TimeoutError");
    return await Promise.resolve(answer);
  };
  answer(path: string, body: Value, authorization: string | null): Response {
    const [token, owner] = (authorization ?? "").replace("Bearer ", "").split("|");
    if (token !== this.token) return this.refuse(401, "ExpiredToken");
    const address = String(body.space ?? space(owner!));
    const found = this.spaces.get(address);
    if (path === "com.atproto.space.createSpace") {
      if (found) return this.refuse(400, "SpaceAlreadyExists");
      this.spaces.set(space(owner!), { policy: body.policy as Value, records: new Map() });
      return Response.json({ uri: space(owner!) });
    }
    if (!found || address !== space(owner!)) return this.refuse(400, "SpaceNotFound");
    if (path === "com.atproto.space.getSpace") return Response.json({ space: address, policy: found.policy });
    if (path === "com.atproto.space.updateSpace") { found.policy = body.policy as Value; return Response.json({}); }
    const record = `${body.collection}/${body.rkey}`;
    if (path === "com.atproto.space.getRecord")
      return found.records.has(record) ? Response.json({ value: found.records.get(record) }) : this.refuse(400, "RecordNotFound");
    if (path === "com.atproto.space.listRecords") {
      const all = [...found.records].filter(([key]) => key.startsWith(`${body.collection}/`)).reverse();
      const from = Number(body.cursor ?? 0), to = from + Number(body.limit);
      return Response.json({ records: all.slice(from, to).map(([key, value]) => ({ rkey: key.split("/")[1], value })),
        ...(to < all.length ? { cursor: String(to) } : {}) });
    }
    if (path === "com.atproto.space.putRecord") {
      this.puts.push(record);
      found.records.set(record, body.record as Value);
      return Response.json({ uri: `${address}/${body.repo}/${record}`, cid: "c", validationStatus: "unknown" });
    }
    return this.refuse(501, "MethodNotImplemented");
  }
  records = (owner: string) => this.spaces.get(space(owner))?.records ?? new Map<string, Value>();
}

/** The list as claim_chat_copies and finish_chat_copies keep it, without the clock. */
class List {
  waiting = new Map<string, ChatCopy[]>();
  spaces = new Map<string, string>();
  results: Record<string, string> = {};
  leased = new Map<string, string>();
  asked: (string | null)[] = [];
  paused = new Set<string>();
  refused: string[] = [];
  /** the accounts whose chats are to be read, what came of it, and what was handed over */
  toRead: string[] = [];
  read: Record<string, boolean> = {};
  brought: Record<string, Value[]> = {};
  constructor(public accounts: Account[]) {}
  of = (name: string) => this.waiting.get(name) ?? [];
  rpc = (fn: string, args: Value) => {
    if (fn === "claim_chat_copies") {
      this.asked.push(args.p_user as string | null);
      const account = this.accounts.find((a) => this.of(a.user_id).length && ![...this.leased.values()].includes(a.user_id) && !this.paused.has(a.user_id));
      if (!account) return Promise.resolve({ data: null, error: null });
      const claim = crypto.randomUUID();
      this.leased.set(claim, account.user_id);
      const entries = [...this.of(account.user_id)].sort((a, b) => Number(b.urgent) - Number(a.urgent));
      return Promise.resolve({ data: { claim, did: account.did, user_id: account.user_id, space: this.spaces.get(account.user_id) ?? null, entries }, error: null });
    }
    if (fn === "claim_chat_reading") {
      const account = this.accounts.find((a) => a.user_id === this.toRead[0]);
      this.toRead.shift();
      return Promise.resolve({ data: account ? { user_id: account.user_id, did: account.did } : null, error: null });
    }
    if (fn === "bring_account_chats" || fn === "finish_chat_reading") {
      const name = String(args.p_user_id);
      assertEquals(args.p_did, this.accounts.find((a) => a.user_id === name)!.did);
      if (fn === "finish_chat_reading") this.read[name] = args.p_read as boolean;
      else (this.brought[name] ??= []).push(...args.p_chats as Value[]);
      return Promise.resolve({ data: null, error: null });
    }
    assertEquals(fn, "finish_chat_copies");
    const user = this.leased.get(String(args.p_claim))!;
    this.leased.delete(String(args.p_claim));
    const done = args.p_done as { id: string; rev: number }[];
    this.refused.push(...args.p_refused as string[]);
    this.waiting.set(user, this.of(user).filter((e) => !done.some((d) => d.id === e.id && d.rev === e.rev)));
    this.results[user] = String(args.p_result);
    if (args.p_space !== null) this.spaces.set(user, String(args.p_space));
    if (args.p_result !== "ok" || (args.p_refused as string[]).length) this.paused.add(user);
    return Promise.resolve({ data: true, error: null });
  };
  again() { this.paused.clear(); }
}

async function setup(names: string[], run: (at: {
  homes: Homes; list: List; go: (user?: string | null) => Promise<void>; deps: ChatCopyDeps<Account>; accounts: Account[]; logs: string[];
}) => Promise<void>, homeOf = (_name: string) => "one") {
  const homes = new Homes();
  // a DID of its own per test: the writer keeps sessions while the worker lives
  const tag = crypto.randomUUID().replaceAll(/[^a-f]/g, "").slice(0, 8);
  const accounts = names.map((name) => ({ user_id: name, did: did(name + tag), home: homeOf(name) }));
  const list = new List(accounts);
  const deps: ChatCopyDeps<Account> = {
    load: (id) => Promise.resolve(accounts.find((a) => a.user_id === id) ?? null),
    home: (account) => home(account.home),
    signIn: async (account) => {
      homes.signIns++;
      if (homes.odd("com.atproto.server.createSession", {}, new URL(home(account.home).pdsUrl)) === "dead") throw new TypeError("error sending request");
      const part = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 7200 }));
      // the stand-in reads the owner from the token; the middle part is what the writer reads
      return await Promise.resolve({ did: account.did!, token: `${homes.token}|${account.did}|.${part}.` });
    },
    reader: () => null,
    alone: (_id, work) => work(),
  };
  const logs: string[] = [];
  const kept = { fetch: globalThis.fetch, warn: console.warn, error: console.error };
  globalThis.fetch = homes.fetch as typeof fetch;
  console.warn = console.error = (...words: unknown[]) => { logs.push(words.map(String).join(" ")); };
  const admin = { rpc: list.rpc } as never;
  try {
    await run({ homes, list, deps, accounts, logs, go: (user = null) => runChatCopies(admin, user, deps) });
  } finally { globalThis.fetch = kept.fetch; console.warn = kept.warn; console.error = kept.error; }
  for (const line of logs) assert(!/private words|did:plc|SSSS|session-/.test(line), `a log line says too much: ${line}`);
}

Deno.test("a chat and its messages are written into the owner's own chat Space, which nobody else reads", async () => {
  await setup(["anna"], async ({ homes, list, go, accounts }) => {
    const entries = [chat({ peer: "P".repeat(43) }), message(1), message(2, { mine: false, speaker: 2 })];
    list.waiting.set("anna", entries);
    await go();
    const owner = accounts[0]!.did!;
    assertEquals(homes.spaces.get(space(owner))?.policy,
      { $type: "com.atproto.memberspace.policy", publicRead: false, publicWrite: false, allowedApps: [] });
    assertEquals([...homes.records(owner).keys()], entries.map((e) => `${e.collection}/${e.key}`));
    assertEquals(homes.records(owner).get(`${MESSAGE}/${entries[2]!.key}`), entries[2]!.record);
    const { updatedAt, ...record } = homes.records(owner).get(`${CHAT}/${CHAT_KEY}`)!;
    const { updatedAt: _then, ...wanted } = entries[0]!.record;
    assertEquals(record, wanted);
    assert(Date.now() - Date.parse(String(updatedAt)) < 60_000);
    assertEquals([list.of("anna").length, list.results], [0, { anna: "ok" }]);
    // the next message needs neither another sign-in nor another look at the Space
    homes.calls = [];
    list.waiting.set("anna", [message(3)]);
    await go();
    assertEquals([homes.calls, homes.signIns], [["putRecord"], 1]);
  });
});

Deno.test("a home that is away or answers too late: nothing is taken off the list, and nothing is written twice", async () => {
  await setup(["anna"], async ({ homes, list, go, accounts }) => {
    const owner = accounts[0]!.did!;
    list.waiting.set("anna", [chat(), message(1), message(2)]);
    homes.odd = () => "dead";
    await go();
    assertEquals([list.of("anna").length, list.results.anna], [3, "away"]);
    // the home wrote message 1 but its answer never came
    list.again();
    homes.odd = (path, body) => path.endsWith("putRecord") && body.rkey === message(1).key ? "lost" : undefined;
    await go();
    assertEquals([list.of("anna").map((e) => e.key), list.results.anna], [[message(1).key, message(2).key], "away"]);
    list.again();
    homes.odd = () => undefined;
    await go();
    assertEquals([list.of("anna").length, homes.records(owner).size], [0, 3]);
    assertEquals(homes.puts.filter((key) => key === `${MESSAGE}/${message(2).key}`).length, 1);
  });
});

Deno.test("an answer that does not confirm the record keeps it on the list", async () => {
  await setup(["anna"], async ({ homes, list, go }) => {
    list.waiting.set("anna", [message(1)]);
    homes.odd = (path) => path.endsWith("putRecord") ? Response.json({ uri: "at:space/somewhere/else" }) : undefined;
    await go();
    assertEquals([list.of("anna").length, list.results.anna], [1, "away"]);
  });
});

Deno.test("a record the home refuses waits by itself; a home that refuses everything is left alone", async () => {
  await setup(["anna"], async ({ homes, list, go }) => {
    list.waiting.set("anna", [message(1), message(2), message(3)]);
    homes.odd = (path, body) => path.endsWith("putRecord") && body.rkey === message(2).key ? homes.refuse(400, "InvalidRequest") : undefined;
    await go();
    assertEquals([list.of("anna").map((e) => e.key), list.refused.length, list.results.anna], [[message(2).key], 1, "ok"]);
    list.again();
    list.waiting.set("anna", [1, 2, 3, 4, 5].map((n) => message(n)));
    homes.puts = [];
    homes.odd = (path) => path.endsWith("putRecord") ? homes.refuse(403, "Forbidden") : undefined;
    await go();
    assertEquals([list.of("anna").length, list.results.anna, homes.calls.filter((c) => c === "putRecord").length], [5, "refused", 3 + 3]);
  });
});

Deno.test("a block is written first, without a secret, and nothing goes past one that is not confirmed", async () => {
  await setup(["anna"], async ({ homes, list, go, accounts }) => {
    const owner = accounts[0]!.did!;
    list.waiting.set("anna", [chat({ peer: "P".repeat(43) }), message(1)]);
    await go();
    const { mine: _gone, ...blocked } = chat({ blocked: true, ended: true, peer: "P".repeat(43), own: "W".repeat(43) }).record;
    const entry = { ...chat({}, { urgent: true }), record: blocked };
    list.waiting.set("anna", [message(2), entry]);
    homes.puts = [];
    homes.odd = (path, body) => path.endsWith("putRecord") && body.collection === CHAT ? homes.refuse(400, "InvalidRequest") : undefined;
    await go();
    assertEquals([homes.puts, list.of("anna").length, list.results.anna], [[], 2, "refused"]);
    list.again();
    homes.odd = () => undefined;
    await go();
    assertEquals(homes.puts, [`${CHAT}/${CHAT_KEY}`, `${MESSAGE}/${message(2).key}`]);
    const stands = homes.records(owner).get(`${CHAT}/${CHAT_KEY}`)!;
    assertEquals([stands.blocked, stands.ended, "mine" in stands, stands.peer, stands.own], [true, true, false, "P".repeat(43), "W".repeat(43)]);
  });
});

Deno.test("what another app of the owner put into the chat record stays; only a new pair of secrets lifts its block", async () => {
  const stands: Value = { ...chat().record, note: "met at the lake", com_other_field: 1, blocked: true, ended: true, app: "Another app", peer: "O".repeat(43), own: "W".repeat(43) };
  delete stands.mine;
  const writes: Value[] = [];
  const call: HomeCall = (path, _params, body) => {
    if (path.endsWith("getRecord")) return Promise.resolve({ value: stands });
    const { space: at, repo, collection, rkey, record } = body as Record<string, string>;
    writes.push(record as unknown as Value);
    return Promise.resolve({ uri: `${at}/${repo}/${collection}/${rkey}` });
  };
  const claim = (entry: ChatCopy) => ({ claim: "c", did: did("anna"), entries: [entry] });
  assertEquals((await writeChatCopies(call, claim(chat()), Date.now() + 1000)).done.length, 1);
  assertEquals(writes, []);
  await writeChatCopies(call, claim(chat({ peer: "N".repeat(43) }, { renewed: true })), Date.now() + 1000);
  const { updatedAt: _now, ...written } = writes[0]!;
  assertEquals(written, { $type: CHAT, createdAt: "2026-12-01T10:00:00.000Z", app: "Another app", kind: "dating", mine: SECRET,
    peer: "N".repeat(43), note: "met at the lake", com_other_field: 1 });
  // a new pair without the other side's account yet: the old commitment belongs to the old secret
  await writeChatCopies(call, claim(chat({}, { renewed: true })), Date.now() + 1000);
  assertEquals("peer" in writes[1]!, false);
  // written once more as blocked, by an app that does not know the commitment: it stays, and only then
  const { mine: _gone, ...again } = chat({ blocked: true, ended: true }).record;
  await writeChatCopies(call, claim({ ...chat(), record: again }), Date.now() + 1000);
  assertEquals([writes[2]!.blocked, writes[2]!.peer, writes[2]!.own], [true, "O".repeat(43), "W".repeat(43)]);
  assert(writes.slice(0, 2).every((record) => !("own" in record)));
});

Deno.test("whether a chat was ended is what the account says, and a block hides it only while it lasts", async () => {
  let stands: Value = {};
  const call: HomeCall = (path, _params, body) => {
    if (path.endsWith("getRecord")) return Promise.resolve({ value: stands });
    const { space: at, repo, collection, rkey, record } = body as Record<string, string>;
    stands = record as unknown as Value;
    return Promise.resolve({ uri: `${at}/${repo}/${collection}/${rkey}` });
  };
  const ended = async (before: Value, ours: Value, entry: Partial<ChatCopy> = {}) => {
    stands = { ...chat().record, ...before };
    await writeChatCopies(call, { claim: "c", did: did("anna"), entries: [chat(ours, entry)] }, Date.now() + 1000);
    return stands.ended;
  };
  assertEquals(await ended({ ended: true }, {}), true, "another app ended it since this one last looked");
  assertEquals(await ended({}, { ended: true }), undefined, "or took that back");
  assertEquals(await ended({}, { blocked: true, ended: true }), true, "a blocked chat has ended");
  assertEquals(await ended({ blocked: true, ended: true }, {}, { renewed: true }), undefined, "until the block is taken back");
  assertEquals(await ended({ blocked: true, ended: true }, { ended: true }, { renewed: true }), true, "unless it had ended before that");
});

Deno.test("a private note is the only thing a note changes in the chat record, a blocked one included", async () => {
  let stands: Value | undefined;
  const call: HomeCall = (path, _params, body) => {
    if (path.endsWith("getRecord")) {
      return stands ? Promise.resolve({ value: stands }) : Promise.reject(Object.assign(new Error("none"), { status: 400, code: "RecordNotFound" }));
    }
    const { space: at, repo, collection, rkey, record } = body as Record<string, string>;
    stands = JSON.parse(JSON.stringify(record)) as Value;
    return Promise.resolve({ uri: `${at}/${repo}/${collection}/${rkey}` });
  };
  const write = async (more: Value, entry: Partial<ChatCopy>) => {
    const written = await writeChatCopies(call, { claim: "c", did: did("anna"), entries: [chat(more, entry)] }, Date.now() + 1000);
    assertEquals(written.done.length, 1);
    const { updatedAt: _now, ...rest } = stands ?? {};
    return rest;
  };
  const other: Value = { $type: CHAT, createdAt: "2026-11-01T10:00:00.000Z", app: "Another app", kind: "friends", note: "old", com_other_field: 1,
    blocked: true, ended: true, peer: "O".repeat(43), own: "W".repeat(43) };
  stands = other;
  assertEquals(await write({ note: "by the lake" }, { noted: true, part: true }), { ...other, note: "by the lake" });
  const { note: _note, ...bare } = other;
  assertEquals(await write({}, { noted: true, part: true }), bare);
  // the note waits together with an older state of the chat: the block of the other app stays
  assertEquals(await write({ note: "again" }, { noted: true }), { ...bare, note: "again" });
  // written together with the chat itself: this app's note, not the one that stands there
  stands = { ...chat().record, note: "old", com_other_field: 1 };
  assertEquals(await write({ note: "new" }, { noted: true }), { $type: CHAT, createdAt: "2026-12-01T10:00:00.000Z", app: "Cherishly", kind: "dating", mine: SECRET,
    note: "new", com_other_field: 1 });
  assertEquals("note" in await write({}, { noted: true }), false);
  // the record is gone from the account: it is written again as a whole
  stands = undefined;
  assertEquals((await write({ note: "here" }, { noted: true, part: true })).mine, SECRET);
});

Deno.test("one dead home does not hold up the accounts of another, nor a dead account its neighbour", async () => {
  await setup(["dead", "anna", "gone", "ben"], async ({ homes, list, go, deps, accounts }) => {
    for (const { user_id } of accounts) list.waiting.set(user_id, [chat(), message(1)]);
    const load = deps.load;
    deps.load = (id) => id === "gone" ? Promise.resolve(null) : load(id); // its credential was removed just now
    homes.odd = (_path, _body, url) => url.host === "pds.two.test" ? "dead" : undefined;
    await go();
    assertEquals(list.results, { dead: "away", anna: "ok", gone: "later", ben: "ok" });
    assertEquals(accounts.map(({ user_id }) => list.of(user_id).length), [2, 0, 2, 0]);
  }, (name) => name === "dead" ? "two" : "one");
});

Deno.test("a session that ended is renewed once; a password that no longer works is said as such", async () => {
  await setup(["anna"], async ({ homes, list, go, deps, accounts, logs }) => {
    list.waiting.set("anna", [message(1)]);
    await go();
    homes.token = "session-2";
    list.waiting.set("anna", [message(2)]);
    await go();
    assertEquals([homes.signIns, list.results.anna, homes.records(accounts[0]!.did!).size], [2, "ok", 2]);
    homes.token = "session-3";
    deps.signIn = () => Promise.reject(Object.assign(new Error("PDS com.atproto.server.createSession failed (401)"), { status: 401 }));
    list.waiting.set("anna", [message(3)]);
    await go();
    assertEquals([list.of("anna").length, list.results.anna], [1, "signed_out"]);
    assertEquals(logs, ["Chat copies of one account wait: signed_out"]);
  });
});

Deno.test("the backup home, and it alone, may read the chats; that follows every change of the backup", async () => {
  await setup(["anna"], async ({ homes, list, go, deps, accounts }) => {
    const owner = accounts[0]!.did!;
    const policy = () => homes.spaces.get(space(owner))?.policy;
    const names = (client: string | null) => ({ $type: "com.atproto.memberspace.policy", publicRead: client !== null, publicWrite: false, allowedApps: client ? [client] : [] });
    deps.reader = () => reader("backup");
    list.waiting.set("anna", [message(1)]);
    await go();
    assertEquals(policy(), names(reader("backup")));
    // the backup changes: at once, for a Space that is there (backup-adapter.ts) ...
    const call: HomeCall = (path, params, body) => withHome(home("one").endpoints, () => pdsJson(path, `${homes.token}|${owner}|`, params, body));
    await giveChatsTo(call, owner, reader("other"));
    assertEquals(policy(), names(reader("other")));
    await giveChatsTo(call, owner, null, reader("backup")); // the old backup is removed after the new one came
    assertEquals(policy(), names(reader("other")));
    await giveChatsTo(call, owner, null, reader("other"));
    assertEquals(policy(), names(null));
    await giveChatsTo(call, did("nochats"), reader("backup")); // no Space yet: it gets its reader when it is made
    // ... and before the next copy, if that did not happen
    deps.reader = () => reader("other");
    list.waiting.set("anna", [message(2)]);
    await go();
    assertEquals(policy(), names(reader("other")));
    // busy with the account's sharing: later, without a word to the home
    deps.reader = () => null;
    deps.alone = () => Promise.resolve(null);
    homes.calls = [];
    list.waiting.set("anna", [message(3)]);
    await go();
    assertEquals([homes.calls, list.results.anna, list.of("anna").length], [[], "later", 1]);
    list.again();
    deps.alone = (_id, work) => work();
    deps.signIn = () => Promise.reject(new TryLater());
    accounts[0]!.home = "two"; // moved: no kept session
    await go();
    assertEquals(list.results.anna, "later");
  });
});

Deno.test("a chat Space that is gone from the account is made again", async () => {
  await setup(["anna"], async ({ homes, list, go, accounts }) => {
    list.waiting.set("anna", [message(1)]);
    await go();
    homes.spaces.clear();
    list.waiting.set("anna", [message(2)]);
    await go();
    assertEquals([list.of("anna").length, list.spaces.get("anna")], [1, ""]);
    list.again();
    await go();
    assertEquals([list.of("anna").length, homes.records(accounts[0]!.did!).size], [0, 1]);
  });
});

Deno.test("the chats of an account somebody waits for are read from its home, all pages, and reported as read", async () => {
  await setup(["anna", "ben"], async ({ homes, list, go, accounts }) => {
    const records = new Map<string, Value>();
    for (let i = 0; i < 130; i++) records.set(`${CHAT}/3lchat${i}`, chat({ own: "O".repeat(43), blocked: i === 7 }).record);
    records.set(`${MESSAGE}/3lmessage`, message(1).record);
    homes.spaces.set(space(accounts[0]!.did!), { policy: {}, records });
    // ben never chatted anywhere: he has no chat Space, and that is an answer too
    list.toRead = ["anna", "ben"];
    await go("somebody else");
    assertEquals(list.read, { anna: true, ben: true });
    assertEquals([list.brought.anna!.length, list.brought.ben], [130, undefined]);
    assertEquals(list.brought.anna!.find((c) => c.key === "3lchat7"), {
      key: "3lchat7", createdAt: "2026-12-01T10:00:00.000Z", app: "Cherishly", kind: "dating", ended: false, blocked: true,
      note: undefined, mine: SECRET, peer: undefined, own: "O".repeat(43),
    });
    assertEquals(homes.puts, []);
  });
});

Deno.test("an account that cannot be read is reported as not read, and holds up no other", async () => {
  await setup(["away", "wrong", "lost", "moved", "fine"], async ({ homes, list, go, accounts, deps }) => {
    for (const account of accounts) homes.spaces.set(space(account.did!), { policy: {}, records: new Map([[`${CHAT}/${CHAT_KEY}`, chat().record]]) });
    homes.odd = (_path, _body, url) => url.host === "pds.away.test" ? "dead"
      // an answer without a list of records is no answer: it must not pass for "no chats"
      : url.host === "pds.wrong.test" ? Response.json({}) : url.host === "pds.lost.test" ? homes.refuse(502, "UpstreamFailure") : undefined;
    const load = deps.load;
    deps.load = async (id) => id === "moved" ? { ...(await load(id))!, did: did("another") } : await load(id);
    list.toRead = accounts.map((account) => account.user_id);
    await go();
    assertEquals(list.read, { away: false, wrong: false, lost: false, moved: false, fine: true });
    assertEquals(Object.keys(list.brought), ["fine"]);
  }, (name) => name);
});

Deno.test("the job shows its key, a member their session; the answer tells neither anything", async () => {
  await setup(["anna"], async ({ list, homes, deps }) => {
    Deno.env.set("ODP_CHAT_COPIES_KEY", KEY);
    try {
      const auth = { auth: { getUser: (token: string) => Promise.resolve(token === "annas-session"
        ? { data: { user: { id: "anna" } }, error: null } : { data: { user: null }, error: { message: "no" } }) } } as never;
      const answer = (status: number, value: unknown) => Response.json(value, { status });
      const ask = async (bearer: string) => {
        const response = await answerCopyChats({ rpc: list.rpc } as never, auth, bearer, deps, answer);
        return [response.status, await response.json()];
      };
      assertEquals(await ask("a guess"), [401, { error: "Sign-in required" }]);
      assertEquals(list.asked, []);
      list.waiting.set("anna", [message(1)]);
      assertEquals(await ask(KEY), [202, { ok: true }]);
      assert(list.asked.length && list.asked.every((user) => user === null));
      list.asked = [];
      homes.odd = () => "dead";
      list.waiting.set("anna", [message(2)]);
      assertEquals(await ask("annas-session"), [202, { ok: true }]);
      assert(list.asked.length && list.asked.every((user) => user === "anna"));
      assertEquals(list.results.anna, "away");
      Deno.env.set("ODP_CHAT_COPIES_KEY", "");
      assertEquals((await ask(""))[0], 401);
    } finally { Deno.env.delete("ODP_CHAT_COPIES_KEY"); }
  });
});

Deno.test("the function itself: the job's call signs in at the member's home with the kept password and writes", async () => {
  const sealed = async () => {
    const key = await crypto.subtle.importKey("raw", new Uint8Array(32).fill(7), "AES-GCM", false, ["encrypt"]);
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const text = new TextEncoder().encode(JSON.stringify({ password: "kept-password", recoveryKey: "k", recoveryDid: "did:key:z" }));
    const b = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
    return `${b(nonce)}.${b(new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, text)))}`;
  };
  const env: Record<string, string> = {
    SUPABASE_URL: "https://supabase.test", SUPABASE_PUBLISHABLE_KEYS: '{"default":"public-key"}', SUPABASE_SECRET_KEYS: '{"default":"service-key"}',
    ODP_MANAGED_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))), ODP_CHAT_COPIES_KEY: KEY,
  };
  const old = Object.keys(env).map((name) => [name, Deno.env.get(name)] as const);
  for (const [name, value] of Object.entries(env)) Deno.env.set(name, value);
  const kept = globalThis.fetch;
  const homes = new Homes();
  const ID = "00000000-0000-4000-8000-0000000000a1", DID = did("entry");
  const list = new List([{ user_id: ID, did: DID, home: "open-dating" }]);
  const row = { user_id: ID, did: DID, handle: "c-anna.test", encrypted_secret: await sealed(), home: "open-dating", backup_home: null,
    backup_enabled: false, backup_enrolled_at: null, directory_pending: false, sharing_mode: "cherishly-only", sharing_app_ids: ["cherishly"], sharing_client_ids: [] };
  const signIns: Value[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const body = init?.body ? JSON.parse(String(init.body)) as Value : {};
    if (url.host === "supabase.test") {
      if (url.pathname === "/auth/v1/user") return Response.json({ message: "no session" }, { status: 401 });
      if (url.pathname === "/rest/v1/odp_managed_accounts") return Response.json(row);
      const fn = url.pathname.replace("/rest/v1/rpc/", "");
      if (fn.endsWith("_odp_owner_migration")) return Response.json("lease");
      assertEquals(new Headers(init?.headers).get("apikey"), "service-key");
      return Response.json((await list.rpc(fn, body)).data);
    }
    if (url.pathname.endsWith("createSession")) { signIns.push(body); return Response.json({ did: DID, accessJwt: `${homes.token}|${DID}|` }); }
    return await homes.fetch(input, init);
  }) as typeof fetch;
  try {
    const call = (bearer: string) => handle(new Request("https://functions.test/odp-managed", {
      method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, body: JSON.stringify({ operation: "copy-chats" }) }));
    list.waiting.set(ID, [chat(), message(1)]);
    assertEquals((await call("another-key")).status, 401);
    assertEquals([homes.calls, list.of(ID).length], [[], 2]);
    const answered = await call(KEY);
    assertEquals([answered.status, await answered.json()], [202, { ok: true }]);
    assertEquals([list.of(ID).length, homes.records(DID).size, signIns], [0, 2, [{ identifier: DID, password: "kept-password" }]]);
  } finally {
    globalThis.fetch = kept;
    for (const [name, value] of old) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
});
