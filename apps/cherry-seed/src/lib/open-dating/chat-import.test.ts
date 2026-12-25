import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  lab: false,
  rpc: vi.fn(),
  restoreSpace: vi.fn(),
  request: vi.fn(),
}));
vi.mock("@/lib/cherishly/client", () => ({ db: () => ({ rpc: mocks.rpc }) }));
vi.mock("./auth", () => ({
  get LAB_ENABLED() {
    return mocks.lab;
  },
  restoreSpace: mocks.restoreSpace,
}));

type Rec = { rkey: string; value: unknown };
type Mark = { newest: string; rest: string | null; whole: boolean };

const DID = "did:plc:annaaaaaaaaaaaaaaaaaaaaa";
const CHAT = "com.opendatingprotocol.chat";
const MESSAGE = "com.opendatingprotocol.chatMessage";
/** The nth record's key: a higher n is newer. */
const key = (n: number) =>
  `3k${String(n)
    .padStart(11, "0")
    .replace(/\d/g, (d) => "234567abcd"[Number(d)]!)}`;
const message = (n: number, more: object = {}): Rec => ({
  rkey: key(n),
  value: {
    $type: MESSAGE,
    chat: key(1),
    mine: n % 2 === 0,
    text: `line ${n}`,
    createdAt: "2026-11-01T10:00:00.000Z",
    via: "person",
    ...more,
  },
});
const chat = (n: number, more: object = {}): Rec => ({
  rkey: key(n),
  value: {
    $type: CHAT,
    createdAt: "2026-11-01T10:00:00.000Z",
    app: "Harbor",
    kind: "date",
    ...more,
  },
});

/** The member's own home: newest first, 100 a page, and a cursor that is the last record's address. */
let home: { chats: Rec[]; messages: Rec[] } | null;
let odd: ((collection: string, cursor: string | null) => Response | undefined) | undefined;
/** The database: what it has, and how far it knows the account was read. */
let kept: Map<string, Record<string, unknown>>;
let chats: Record<string, unknown>[];
let mark: { newest: string | null; rest: string | null; whole: boolean } | null;
let room: number;
/** Once the chats were handed over: down to here, because one of them is new and began about then. */
let began: string | null;
let log: string[];
let look: (now?: boolean) => void;
let useChatLook: typeof import("./chat-import").useChatLook;

const asked = (name: string) => log.filter((entry) => entry.startsWith(name));
const settled = async () => {
  for (let i = 0; i < 400; i++) await vi.advanceTimersByTimeAsync(0);
};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.resetModules();
  mocks.lab = false;
  home = { chats: [chat(1)], messages: [] };
  odd = undefined;
  kept = new Map();
  chats = [];
  mark = { newest: null, rest: null, whole: true };
  room = 1e9;
  began = null;
  log = [];
  mocks.restoreSpace.mockResolvedValue({ did: DID, request: mocks.request });
  mocks.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
    // what the real database does not take: a NUL, or half of a character
    const body = JSON.stringify(args ?? {});
    if (/\\u0000|\\ud[89a-f]/i.test(body)) return { data: null, error: { code: "22P05" } };
    if (fn === "my_chat_reading") return { data: mark && { did: DID, ...mark }, error: null };
    if (args["p_did"] !== DID) return { data: null, error: { code: "P0001" } };
    if (fn === "bring_chats") {
      const list = args["p_chats"] as Record<string, unknown>[];
      log.push(`chats ${list.length}`);
      chats.push(...list);
      if (began !== null && mark) mark = { ...mark, newest: began };
    } else if (fn === "bring_chat_messages") {
      const list = args["p_messages"] as Record<string, unknown>[];
      const m = args["p_mark"] as Mark | null;
      for (const l of list) if (kept.size < room) kept.set(String(l["key"]), l);
      if (m) mark = { newest: m.newest, rest: m.rest, whole: false };
      log.push(
        `messages ${list.length}${m ? ` ${m.rest === null ? "to the end" : "so far"}` : ""}`,
      );
      return { data: { new: 0, room: kept.size < room }, error: null };
    } else if (fn === "connect_my_chats")
      log.push(args["p_read"] === true ? "all chats read" : "connect");
    return { data: null, error: null };
  });
  mocks.request.mockImplementation(async (address: string, init?: RequestInit) => {
    expect(init?.method ?? "GET").toBe("GET");
    const url = new URL(address, "https://home.test");
    expect(url.pathname).toBe("/xrpc/com.atproto.space.listRecords");
    const q = url.searchParams;
    expect(q.get("space")).toBe(`at:space/${DID}/com.opendatingprotocol.chatSpace/chats`);
    expect(q.get("repo")).toBe(DID);
    const collection = String(q.get("collection"));
    const cursor = q.get("cursor");
    log.push(`read ${collection === CHAT ? "chats" : "messages"}`);
    const answer = odd?.(collection, cursor);
    if (answer) return answer;
    if (!home) return Response.json({ error: "SpaceNotFound" }, { status: 400 });
    const all = [...(collection === CHAT ? home.chats : home.messages)].sort((a, b) =>
      a.rkey < b.rkey ? 1 : -1,
    );
    if (cursor && !cursor.startsWith("at:"))
      return Response.json({ error: "InvalidCursor" }, { status: 400 });
    const after = cursor?.split("/").at(-1);
    const records = all.filter((r) => !after || r.rkey < after).slice(0, 100);
    return Response.json({
      records,
      ...(records.length === 100 ? { cursor: `at:x/${records.at(-1)!.rkey}` } : {}),
    });
  });
  ({ bringInMyChats: look, useChatLook } = await import("./chat-import"));
});
afterEach(() => vi.useRealTimers());

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => message(from + i));

describe("bringing in the member's own chats", () => {
  it("reads the chats, looks for what fits, then reads every message, newest first", async () => {
    home!.messages = range(1, 250);
    look(true);
    await settled();
    expect(log).toEqual([
      "read chats",
      "chats 1",
      "all chats read",
      "read messages",
      "messages 100 so far",
      "read messages",
      "messages 100 so far",
      "read messages",
      "messages 50 to the end",
      "connect",
    ]);
    expect(kept.size).toBe(250);
    expect(mark).toEqual({ newest: key(250), rest: null, whole: false });
    expect(mocks.restoreSpace).toHaveBeenCalledWith({ makeAccount: false });
  });

  it("hands over the fields of the records and nothing else", async () => {
    home!.chats = [
      chat(1, {
        mine: "S",
        peer: "P",
        own: "O",
        note: "a\u0000b",
        blocked: "yes",
        ended: true,
        com_other: { x: 1 },
      }),
      { rkey: key(2), value: null },
    ];
    home!.messages = [
      message(3, { text: "half \ud83d of it", person: "key-1", speaker: "2", secret: "x" }),
      message(4, { mine: "true", speaker: 2 }),
    ];
    look(true);
    await settled();
    expect(chats[1]).toEqual({
      key: key(1),
      createdAt: "2026-11-01T10:00:00.000Z",
      app: "Harbor",
      kind: "date",
      ended: true,
      blocked: false,
      note: "ab",
      mine: "S",
      peer: "P",
      own: "O",
    });
    expect(kept.get(key(3))).toEqual({
      key: key(3),
      chat: key(1),
      mine: false,
      person: "key-1",
      text: "half  of it",
      createdAt: "2026-11-01T10:00:00.000Z",
      via: "person",
    });
    expect(kept.get(key(4))).toMatchObject({ mine: undefined, speaker: 2 });
  });

  it("stops at what it has already, and always reads the chats again", async () => {
    home!.messages = range(1, 250);
    mark = { newest: key(240), rest: null, whole: false };
    look(true);
    await settled();
    expect(log).toEqual([
      "read chats",
      "chats 1",
      "all chats read",
      "read messages",
      "messages 100 to the end",
      "connect",
    ]);
    expect(mark).toEqual({ newest: key(250), rest: null, whole: false });
  });

  it("reads further down for a chat that was not there the last time", async () => {
    home!.messages = range(1, 350);
    mark = { newest: key(350), rest: null, whole: false };
    began = key(120);
    look(true);
    await settled();
    expect(asked("messages")).toEqual(["messages 100", "messages 100", "messages 100 to the end"]);
    expect([...kept.keys()].sort()[0]).toBe(key(51));
    expect(mark).toEqual({ newest: key(350), rest: null, whole: false });
  });

  it("goes on where it was interrupted, and does not lose what came meanwhile", async () => {
    home!.messages = range(1, 490);
    odd = (_collection, cursor) =>
      cursor?.endsWith(key(291)) ? new Response("", { status: 503 }) : undefined;
    look(true);
    await settled();
    expect(kept.size).toBe(200);
    expect(mark).toMatchObject({ newest: key(490), rest: `at:x/${key(291)}` });

    odd = undefined;
    home!.messages = range(1, 720);
    log = [];
    look(true);
    await settled();
    expect(kept.size).toBe(720);
    expect(mark).toEqual({ newest: key(720), rest: null, whole: false });
    // three pages of new ones, three of the rest, and none in between twice
    expect(asked("messages")).toHaveLength(6);
  });

  it("says nothing about how far it read before it reached what it had", async () => {
    home!.messages = range(1, 500);
    mark = { newest: key(100), rest: `at:x/${key(60)}`, whole: false };
    odd = (_collection, cursor) =>
      cursor?.endsWith(key(301)) ? new Response("", { status: 503 }) : undefined;
    look(true);
    await settled();
    expect(mark).toEqual({ newest: key(100), rest: `at:x/${key(60)}`, whole: false });
    odd = undefined;
    look(true);
    await settled();
    expect(mark).toEqual({ newest: key(500), rest: null, whole: false });
    // everything but what a time before this had: 61 to 100
    expect([...kept.keys()].filter((k) => k <= key(60))).toHaveLength(60);
  });

  it("starts again from the top when the place to go on from is no longer known", async () => {
    home!.messages = range(1, 150);
    mark = { newest: key(150), rest: "from another home", whole: false };
    look(true);
    await settled();
    expect(kept.size).toBe(150);
    expect(mark).toEqual({ newest: key(150), rest: null, whole: false });
  });

  it("is done with an account that is full or empty", async () => {
    home!.messages = range(1, 500);
    room = 200;
    look(true);
    await settled();
    expect(mark).toEqual({ newest: key(500), rest: null, whole: false });
    expect(asked("read messages")).toHaveLength(2);

    room = 1e9;
    home!.messages = [];
    mark = { newest: null, rest: null, whole: true };
    look(true);
    await settled();
    expect(mark).toEqual({ newest: "2222222222222", rest: null, whole: false });
  });

  it("keeps the message checkpoint when the home repeats its cursor", async () => {
    odd = (collection) =>
      collection === MESSAGE
        ? Response.json({ records: [message(1)], cursor: "at:x/same" })
        : undefined;
    mark = { newest: null, rest: null, whole: true };
    log = [];
    look(true);
    await settled();
    expect(asked("read messages")).toHaveLength(2);
    expect(mark).toMatchObject({ rest: "at:x/same" });
    expect(asked("connect")).toEqual([]);
  });

  it("leaves a chat scan unfinished when the home cycles between cursors", async () => {
    // two pages that send each other on, for ever
    odd = (collection, cursor) =>
      Response.json({
        records: [collection === CHAT ? chat(1) : message(1)],
        cursor: cursor === "at:x/one" ? "at:x/two" : "at:x/one",
      });
    look(true);
    await settled();
    expect(asked("read chats")).toHaveLength(3);
    expect(asked("all chats read")).toEqual([]);
    expect(asked("read messages")).toEqual([]);
  });

  it("leaves a chat scan unfinished when the page budget runs out", async () => {
    odd = (_collection, cursor) =>
      Response.json({ records: [], cursor: String(Number(cursor) + 1) });
    look(true);
    await settled();
    expect(asked("read chats")).toHaveLength(40);
    expect(asked("all chats read")).toEqual([]);
    expect(asked("read messages")).toEqual([]);
  });

  it("asks the home nothing for someone without an account of their own here", async () => {
    mark = null;
    look(true);
    await settled();
    expect(mocks.restoreSpace).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();

    mark = { newest: null, rest: null, whole: true };
    mocks.restoreSpace.mockResolvedValue({ did: "did:plc:someoneelse", request: mocks.request });
    look(true);
    await settled();
    expect(mocks.request).not.toHaveBeenCalled();
    mocks.restoreSpace.mockResolvedValue(null);
    look(true);
    await settled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("says that all chats were read only when they were: every page, or none at all", async () => {
    const chatsOf = (n: number) => Array.from({ length: n }, (_, i) => chat(i + 1));
    home!.chats = chatsOf(250);
    look(true);
    await settled();
    expect(log.slice(0, 7)).toEqual([
      "read chats",
      "chats 100",
      "read chats",
      "chats 100",
      "read chats",
      "chats 50",
      "all chats read",
    ]);

    const no = async (answer: Response, on: (cursor: string | null) => boolean) => {
      log = [];
      odd = (collection, cursor) =>
        collection === CHAT && on(cursor) ? answer.clone() : undefined;
      look(true);
      await settled();
      expect(asked("all chats read")).toEqual([]);
      expect(asked("read messages")).toEqual([]);
    };
    // the second page does not come; an answer that is no list; a Space that vanishes half way
    await no(new Response("", { status: 503 }), (cursor) => cursor !== null);
    await no(Response.json({ hello: "world" }), () => true);
    await no(Response.json({ records: [], cursor: 123 }), () => true);
    await no(Response.json({ records: chatsOf(101) }), () => true);
    await no(Response.json({ error: "Forbidden" }, { status: 403 }), () => true);
    await no(Response.json({ error: "SpaceNotFound" }, { status: 400 }), (c) => c !== null);
    // nor when the database did not take them
    odd = undefined;
    log = [];
    const real = mocks.rpc.getMockImplementation()!;
    mocks.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) =>
      fn === "bring_chats" ? { data: null, error: { code: "57014" } } : real(fn, args),
    );
    look(true);
    await settled();
    expect(log).toEqual(["read chats"]);
    mocks.rpc.mockImplementation(real);

    // no chat was ever written into this account
    home = null;
    log = [];
    look(true);
    await settled();
    expect(log.slice(0, 2)).toEqual(["read chats", "all chats read"]);
  });

  it("keeps safety checks pending when the database cannot store safety information", async () => {
    const real = mocks.rpc.getMockImplementation()!;
    mocks.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) =>
      fn === "bring_chats"
        ? { data: { skipped: 1, safetyPending: true }, error: null }
        : real(fn, args),
    );
    look(true);
    await settled();
    expect(asked("all chats read")).toEqual([]);
    expect(asked("read messages")).toEqual([]);
  });

  it("tells the pages how it stands: at once when the chats are read, and again after the messages", async () => {
    const { result } = renderHook(() => useChatLook());
    expect(result.current).toEqual({ reading: false, end: null, times: 0 });
    home!.messages = range(1, 50);
    let answer = () => {};
    const real = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((address: string, init?: RequestInit) =>
      address.includes("chatMessage")
        ? new Promise<Response>((done) => {
            answer = () => void real(address, init).then(done);
          })
        : real(address, init),
    );
    act(() => look(true));
    expect(result.current).toEqual({ reading: "asked", end: null, times: 0 });
    await act(settled);
    // a home can take its time with the messages: what counts for others is known by now
    expect(result.current).toEqual({ reading: "account", end: "read", times: 1 });
    answer();
    await act(settled);
    expect(result.current).toEqual({ reading: false, end: "read", times: 2 });
  });

  it("says why it could not read: the home is away, no permission here, or not connected", async () => {
    const { result } = renderHook(() => useChatLook());
    const ends = async () => {
      act(() => look(true));
      await act(settled);
      expect(result.current.reading).toBe(false);
      return result.current.end;
    };
    mocks.request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await ends()).toBe("away");
    mocks.restoreSpace.mockResolvedValueOnce(null);
    expect(await ends()).toBe("shut");
    mocks.restoreSpace.mockRejectedValueOnce(new Error("no network"));
    expect(await ends()).toBe("away");
    const before = mark;
    mark = null;
    expect(await ends()).toBe("unlinked");
    mark = before;
    // the messages failed, the chats did not
    odd = (collection) => (collection === MESSAGE ? new Response("", { status: 503 }) : undefined);
    expect(await ends()).toBe("read");
  });

  it("does nothing in the lab, and stays quiet when the account has no chats or its home is away", async () => {
    mocks.lab = true;
    look(true);
    await settled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.lab = false;
    home = null;
    look(true);
    await settled();
    expect(asked("messages")).toEqual([]);
    log = [];
    mocks.request.mockRejectedValue(new TypeError("Failed to fetch"));
    look(true);
    await settled();
    expect(log).toEqual([]);
  });

  it("looks at most twice a minute, whatever is opened", async () => {
    look();
    await settled();
    look();
    look();
    await settled();
    expect(asked("read chats")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(30_000);
    look();
    look();
    await settled();
    expect(asked("read chats")).toHaveLength(2);
  });
});
