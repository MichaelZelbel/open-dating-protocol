import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  lab: false,
  rpc: vi.fn(),
  invoke: vi.fn(),
  restoreSpace: vi.fn(),
  request: vi.fn(),
}));
vi.mock("@/lib/cherishly/client", () => ({
  db: () => ({ rpc: mocks.rpc, functions: { invoke: mocks.invoke } }),
}));
vi.mock("./auth", () => ({
  get LAB_ENABLED() {
    return mocks.lab;
  },
  restoreSpace: mocks.restoreSpace,
}));

import { copyChatsSoon, keepChatCopies } from "./chat-copies";

const DID = "did:plc:annaaaaaaaaaaaaaaaaaaaaa";
const SPACE = `at:space/${DID}/com.opendatingprotocol.chatSpace/chats`;
const MESSAGE = "com.opendatingprotocol.chatMessage";
const entry = (key: string) => ({
  id: `id-${key}`,
  rev: 1,
  urgent: false,
  renewed: false,
  collection: MESSAGE,
  key,
  record: { $type: MESSAGE, text: `words of ${key}` },
});

/** What the database answers: what is waiting, and the claims it gives out one after the other. */
let waiting: boolean | null;
let claims: unknown[];
let finished: Record<string, unknown>[];
/** The account's home: its chat Space's records, or null while there is no Space. */
let records: Map<string, unknown> | null;
let policy: unknown;
let refusal: ((path: string) => Response | undefined) | undefined;
let stop = () => {};

const settled = () => vi.advanceTimersByTimeAsync(0);
const asked = (fn: string) => mocks.rpc.mock.calls.filter(([name]) => name === fn).length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.lab = false;
  waiting = true;
  claims = [{ claim: "c1", did: DID, entries: [entry("a"), entry("b")] }];
  finished = [];
  records = null;
  policy = undefined;
  refusal = undefined;
  mocks.invoke.mockResolvedValue({ data: { ok: true }, error: null });
  mocks.rpc.mockImplementation((fn: string, args: Record<string, unknown>) => {
    if (fn === "finish_my_chat_copies") finished.push(args);
    return Promise.resolve({
      data:
        fn === "my_chat_copies_waiting"
          ? waiting
          : fn === "claim_my_chat_copies"
            ? (claims.shift() ?? null)
            : true,
      error: null,
    });
  });
  mocks.request.mockImplementation((address: string, init: RequestInit) => {
    const url = new URL(address, "https://home.test");
    const path = url.pathname.replace("/xrpc/com.atproto.space.", "");
    const odd = refusal?.(path);
    if (odd) return Promise.resolve(odd);
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (path === "createSpace") {
      records = new Map();
      policy = body.policy;
      return Promise.resolve(Response.json({ uri: SPACE }));
    }
    if (!records)
      return Promise.resolve(Response.json({ error: "SpaceNotFound" }, { status: 400 }));
    if (path === "getSpace") return Promise.resolve(Response.json({ policy }));
    if (path === "putRecord") {
      records.set(`${body.collection}/${body.rkey}`, body.record);
      return Promise.resolve(
        Response.json({ uri: `${body.space}/${body.repo}/${body.collection}/${body.rkey}` }),
      );
    }
    throw new Error(`unexpected call ${path}`);
  });
  mocks.restoreSpace.mockResolvedValue({ did: DID, managed: false, request: mocks.request });
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

describe("chats of an account the app does not manage", () => {
  it("are written by the owner's browser when the app opens", async () => {
    stop = keepChatCopies();
    await settled();
    expect([...records!.keys()]).toEqual([`${MESSAGE}/a`, `${MESSAGE}/b`]);
    expect(policy).toMatchObject({ publicRead: false, publicWrite: false, allowedApps: [] });
    expect(finished).toEqual([
      {
        p_claim: "c1",
        p_done: [
          { id: "id-a", rev: 1 },
          { id: "id-b", rev: 1 },
        ],
        p_refused: [],
        p_result: "ok",
      },
    ]);
  });

  it("leave the policy alone that the owner's other apps gave the Space", async () => {
    records = new Map();
    policy = {
      $type: "com.atproto.memberspace.policy",
      publicRead: true,
      allowedApps: ["https://other.test/app"],
    };
    const before = policy;
    stop = keepChatCopies();
    await settled();
    expect(records.size).toBe(2);
    expect(policy).toBe(before);
  });

  it("stay on the list when the home is away, and are tried again a minute later", async () => {
    refusal = (path) => (path === "putRecord" ? new Response("", { status: 502 }) : undefined);
    stop = keepChatCopies();
    await settled();
    expect(finished).toMatchObject([{ p_done: [], p_refused: [], p_result: "away" }]);
    refusal = undefined;
    claims = [{ claim: "c2", did: DID, entries: [entry("a")] }];
    await vi.advanceTimersByTimeAsync(60_000);
    expect(records!.size).toBe(1);
    expect(finished[1]).toMatchObject({ p_claim: "c2", p_result: "ok" });
  });

  it("go into no other account than the one they belong to", async () => {
    claims = [{ claim: "c1", did: "did:plc:somebodyelseaaaaaaaaaaa", entries: [entry("a")] }];
    stop = keepChatCopies();
    await settled();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(finished).toMatchObject([{ p_done: [], p_result: "later" }]);
  });

  it("are written right after sending too", async () => {
    waiting = false;
    stop = keepChatCopies();
    await settled();
    expect(records).toBeNull();
    waiting = true;
    copyChatsSoon();
    await settled();
    expect(records!.size).toBe(2);
  });
});

describe("everyone else's browser", () => {
  it("asks once and never again when the server writes for the account", async () => {
    waiting = null;
    stop = keepChatCopies();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(asked("my_chat_copies_waiting")).toBe(1);
    expect(mocks.restoreSpace).not.toHaveBeenCalled();
    copyChatsSoon();
    await settled();
    expect(asked("my_chat_copies_waiting")).toBe(1);
  });

  it("takes nothing without the account's permission", async () => {
    mocks.restoreSpace.mockResolvedValue(null);
    stop = keepChatCopies();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(asked("claim_my_chat_copies")).toBe(0);
    expect(mocks.restoreSpace).toHaveBeenCalledTimes(1);
  });

  it("lives with a database that does not have the function yet", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });
    stop = keepChatCopies();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
});

it("asks the server to write now, and never says or throws anything when that fails", async () => {
  mocks.invoke.mockRejectedValue(new Error("offline"));
  expect(copyChatsSoon()).toBeUndefined();
  await settled();
  expect(mocks.invoke).toHaveBeenCalledWith("odp-managed", { body: { operation: "copy-chats" } });
});

it("does nothing in the local lab", async () => {
  mocks.lab = true;
  stop = keepChatCopies();
  copyChatsSoon();
  await settled();
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.invoke).not.toHaveBeenCalled();
});
