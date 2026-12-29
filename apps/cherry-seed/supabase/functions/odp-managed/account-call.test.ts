// The browser never gets the token of an account Cherishly keeps: it gets a sealed handle, and what it may
// do with it is a short list. The same calls made by the app's own code are in
// src/lib/open-dating/account-handle.test.ts.
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import { sealHandle } from "./account-call.ts";
import { handle } from "./index.ts";

type Value = Record<string, unknown>;
const ANNA = {
  id: "00000000-0000-4000-8000-00000000000a",
  did: `did:plc:${"a".repeat(24)}`,
};
const BEN = {
  id: "00000000-0000-4000-8000-00000000000b",
  did: `did:plc:${"b".repeat(24)}`,
};
const TOKEN = "the-token-of-the-account";
const PDS = "https://pds.home.test";
const ACCOUNTS = "https://accounts.home.test";
const SHARED = `at:space/did:plc:${"s".repeat(24)}/com.opendatingprotocol.datingSpace/main`;
const PROFILE = "com.opendatingprotocol.profile";
const LISTING = "com.opendatingprotocol.listing";
// A record key in a constant: written next to "rkey:" the leak scan of the open copy takes it for a secret.
const LISTING_TID = "3mbsr6abcdefg";
const CHAT = "com.opendatingprotocol.chat";
const LINE = "com.opendatingprotocol.chatMessage";
const spaceOf = (did: string) => `at:space/${did}/com.opendatingprotocol.datingSpace/profile`;
const chatsOf = (did: string) => `at:space/${did}/com.opendatingprotocol.chatSpace/chats`;
const OWN = spaceOf(ANNA.did);
const MB = 1024 * 1024;
const json = (value: unknown, status = 200) => Response.json(value, { status });
const b64 = (value: Uint8Array) => btoa(String.fromCharCode(...value));

const secret = await (async () => {
  const key = await crypto.subtle.importKey("raw", new Uint8Array(32).fill(7), "AES-GCM", false, [
    "encrypt",
  ]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const text = JSON.stringify({ password: "p", recoveryKey: "k", recoveryDid: "did:key:z" });
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(text),
  );
  return `${b64(iv)}.${b64(new Uint8Array(sealed))}`;
})();
const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
  "sign",
]);
const appJwk = { ...(await crypto.subtle.exportKey("jwk", pair.privateKey)), kid: "k" };

const fresh = () => ({
  /** who is behind each login */
  logins: { anna: ANNA.id, ben: BEN.id } as Record<string, string>,
  confirmed: true,
  rows: [ANNA, BEN].map(({ id, did }) => ({
    user_id: id,
    did,
    handle: "c-x.home.test",
    encrypted_secret: secret,
    home: "home",
    backup_home: null,
    backup_enabled: false,
    backup_enrolled_at: null,
    directory_pending: false,
    sharing_mode: "cherishly-only",
    sharing_app_ids: ["cherishly"],
    sharing_client_ids: [],
    own_password_at: null as string | null,
  })),
  /** a call with a handle is on its way: only such calls are in `home`, and `answer` answers them */
  passing: false,
  home: [] as { method: string; call: string; params: Value; token: string | null }[],
  answer: ((_: Request) => json({ ok: "home" })) as (
    request: Request,
  ) => Response | Promise<Response>,
  logs: [] as string[],
});
type World = ReturnType<typeof fresh>;

async function database(world: World, url: URL, request: Request): Promise<Response> {
  const table = url.pathname.replace("/rest/v1/", "");
  if (table === "/auth/v1/user") {
    const id = world.logins[request.headers.get("authorization")?.slice(7) ?? ""];
    const email_confirmed_at = world.confirmed ? "2026-11-16T00:00:00Z" : null;
    return id
      ? json({ id, email: "member@example.invalid", email_confirmed_at })
      : json({ code: 401 }, 401);
  }
  if (table === "accounts")
    return json({
      person_id: "p1",
      age: 30,
      adult_confirmed_at: "2026-11-16",
      consent_at: "2026-11-16",
    });
  if (table === "people") return json({ household_id: null, joined: true });
  if (table === "odp_connected_accounts") return json([]);
  if (table === "odp_managed_accounts")
    return json(
      world.rows.filter((row) => url.searchParams.get("user_id") === `eq.${row.user_id}`),
    );
  throw new Error(`Unexpected request: ${request.method} ${table}`);
}

async function inWorld(change: (world: World) => void, run: (world: World) => Promise<void>) {
  const world = fresh();
  change(world);
  const kept = { fetch: globalThis.fetch, error: console.error, warn: console.warn };
  const homes = [
    ["home", PDS, ACCOUNTS],
    ["second", "https://pds.second.test", "https://accounts.second.test"],
  ].map(([id, pdsUrl, accountsUrl]) => ({
    id,
    name: `Home ${id}`,
    pdsUrl,
    accountsUrl,
    spaceUri: SHARED,
    handleDomain: `${id}.test`,
    appJwk,
  }));
  const env: Record<string, string> = {
    SUPABASE_URL: "https://supabase.test",
    SUPABASE_PUBLISHABLE_KEYS: '{"default":"public"}',
    SUPABASE_SECRET_KEYS: '{"default":"service"}',
    ODP_MANAGED_ENCRYPTION_KEY: b64(new Uint8Array(32).fill(7)),
    ODP_APP_ID: "cherishly",
    ODP_HOMES: JSON.stringify({ primary: "home", defaultBackup: null, homes }),
  };
  const before = Object.keys(env).map((name) => [name, Deno.env.get(name)] as const);
  for (const [name, value] of Object.entries(env)) Deno.env.set(name, value);
  console.error = console.warn = (...words: unknown[]) => {
    world.logs.push(words.map(String).join(" "));
  };
  globalThis.fetch = async (input, init) => {
    const request = new Request(input as RequestInfo, init);
    const url = new URL(request.url);
    if (url.hostname === "supabase.test") return await database(world, url, request);
    if (url.origin === ACCOUNTS) return json({ ok: true });
    assertEquals(url.origin, PDS);
    const call = url.pathname.replace("/xrpc/", "");
    const token = request.headers.get("authorization");
    if (world.passing) {
      const params = Object.fromEntries(url.searchParams);
      world.home.push({ method: request.method, call, params, token });
      return await world.answer(request);
    }
    if (call === "com.atproto.server.createSession") {
      const { identifier } = await request.json();
      return json({ did: identifier, accessJwt: TOKEN, refreshJwt: `refresh-${TOKEN}` });
    }
    if (call === "com.atproto.space.getDelegationToken") return json({ token: "proof" });
    assertEquals(call, "com.atproto.space.getSpace");
    const allowedApps = [`${ACCOUNTS}/v1/apps/cherishly/client-metadata.json`];
    const $type = "com.atproto.memberspace.policy";
    return json({ policy: { $type, publicRead: true, publicWrite: false, allowedApps } });
  };
  try {
    await run(world);
  } finally {
    globalThis.fetch = kept.fetch;
    console.error = kept.error;
    console.warn = kept.warn;
    for (const [name, value] of before)
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
  }
}

const ask = (headers: Record<string, string>, body?: BodyInit) =>
  handle(
    new Request("https://supabase.test/functions/v1/odp-managed", {
      method: "POST",
      headers,
      ...(body === undefined ? {} : { body }),
    }),
  );
async function open(login = "anna"): Promise<Value> {
  const body = JSON.stringify({ operation: "owner-session", handle: true });
  const response = await ask({ authorization: `Bearer ${login}` }, body);
  assertEquals(response.status, 200);
  return await response.json();
}
type Pass = { login?: string; handle?: string; type?: string; body?: BodyInit };
/** One call through the function, as the browser makes it. */
async function pass(world: World, call: string, { login = "anna", type, body, ...rest }: Pass) {
  const opened = rest.handle ?? String((await open()).handle);
  world.passing = true;
  const headers = {
    authorization: `Bearer ${login}`,
    "x-account-handle": opened,
    "x-account-call": call,
    ...(type ? { "content-type": type } : {}),
  };
  const response = await ask(headers, body);
  world.passing = false;
  return response;
}
const query = (params: Record<string, string>) => `${new URLSearchParams(params)}`;
const SELF = { space: OWN, repo: ANNA.did, collection: PROFILE, rkey: "self" };
const readSelf = `com.atproto.space.getRecord?${query(SELF)}`;
const putSelf = (change: Value = {}) => ({
  type: "application/json",
  body: JSON.stringify({
    ...SELF,
    record: { $type: change.collection ?? PROFILE },
    validate: false,
    ...change,
  }),
});

Deno.test(
  "the browser gets a sealed handle and an address, and nothing the home would take",
  async () => {
    await inWorld(
      () => {},
      async () => {
        const { handle: sealed, ...rest } = await open();
        assertEquals(rest, { ok: true, did: ANNA.did, expiresIn: 600, spaceUri: OWN, pdsUrl: PDS });
        assertMatch(String(sealed), /^[\w-]+\.[\w-]+$/);
        const plain = atob(String(sealed).split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/"));
        for (const word of [TOKEN, ANNA.did, ANNA.id]) assert(!plain.includes(word));
        assert((await open()).handle !== sealed, "each one is sealed anew");
      },
    );
  },
);

Deno.test(
  "what the app does in a profile and its chats is passed on, rebuilt from checked fields",
  async () => {
    const chats = { space: chatsOf(ANNA.did), repo: ANNA.did };
    const more = { foo: "bar", did: BEN.did };
    const calls: [string, Pass, string, Value][] = [
      [`${readSelf}&${query(more)}`, {}, "GET", SELF],
      [
        `com.atproto.space.getRecord?${query({ ...SELF, collection: LISTING, rkey: LISTING_TID })}`,
        {},
        "GET",
        { ...SELF, collection: LISTING, rkey: LISTING_TID },
      ],
      [
        `com.atproto.space.listRecords?${query({ space: OWN, repo: ANNA.did, collection: LISTING, limit: "100" })}`,
        {},
        "GET",
        { space: OWN, repo: ANNA.did, collection: LISTING, limit: "100" },
      ],
      ...[CHAT, LINE].map((collection): [string, Pass, string, Value] => [
        `com.atproto.space.listRecords?${query({ ...chats, collection, limit: "100", cursor: "a::b" })}`,
        {},
        "GET",
        { ...chats, collection, limit: "100", cursor: "a::b" },
      ]),
      [
        `com.atproto.space.getBlob?${query({ space: OWN, repo: ANNA.did, cid: "bafkreiabc" })}`,
        {},
        "GET",
        { space: OWN, repo: ANNA.did, cid: "bafkreiabc" },
      ],
      [
        `com.atproto.space.getDelegationToken?${query({ space: SHARED })}`,
        {},
        "GET",
        { space: SHARED },
      ],
      ["com.atproto.space.putRecord", putSelf(), "POST", {}],
      [
        "com.atproto.space.putRecord",
        putSelf({ collection: LISTING, rkey: LISTING_TID }),
        "POST",
        {},
      ],
      [
        "com.atproto.repo.uploadBlob",
        { type: "image/webp", body: new Uint8Array([1, 2]) },
        "POST",
        {},
      ],
    ];
    for (const [call, sent, method, params] of calls)
      await inWorld(
        () => {},
        async (world) => {
          const response = await pass(world, call, sent);
          assertEquals([response.status, await response.json()], [200, { ok: "home" }], call);
          const token = `Bearer ${TOKEN}`;
          assertEquals(world.home, [{ method, call: call.split("?")[0], params, token }]);
        },
      );
    await inWorld(
      () => {},
      async (world) => {
        let body: Value = {};
        world.answer = async (request) => {
          body = await request.json();
          assertEquals(request.headers.get("content-type"), "application/json");
          return json({});
        };
        const record = { $type: PROFILE, about: "Hi", fromAnotherApp: { kept: true } };
        await pass(world, "com.atproto.space.putRecord", putSelf({ record, validate: true, more }));
        assertEquals(body, { ...SELF, record, validate: false });
      },
    );
  },
);

Deno.test(
  "everything else is refused, whatever it is dressed up as, and never reaches the home",
  async () => {
    const other = { space: spaceOf(BEN.did), repo: BEN.did };
    const get = (params: Value) => `com.atproto.space.getRecord?${query({ ...SELF, ...params })}`;
    const list = (params: Value) =>
      `com.atproto.space.listRecords?${query({ space: OWN, repo: ANNA.did, collection: PROFILE, ...params })}`;
    const put = "com.atproto.space.putRecord";
    const calls: [string, Pass?][] = [
      // what would hand over the account
      ...[
        "server.updateEmail",
        "server.requestEmailUpdate",
        "server.requestPasswordReset",
        "server.resetPassword",
        "server.createAppPassword",
        "server.createSession",
        "server.refreshSession",
        "server.getSession",
        "server.getServiceAuth",
        "server.deleteAccount",
        "server.requestAccountDelete",
        "server.deactivateAccount",
        "identity.signPlcOperation",
        "identity.submitPlcOperation",
        "identity.requestPlcOperationSignature",
        "identity.updateHandle",
        "space.updateSpace",
        "space.deleteSpace",
        "space.createSpace",
        "space.clearRecords",
        "space.deleteRecord",
        "space.applyWrites",
        "space.getSpace",
        "repo.putRecord",
        "repo.getRecord",
      ].map((name): [string, Pass] => [
        `com.atproto.${name}`,
        putSelf({ email: "x@example.test" }),
      ]),
      [`${readSelf}#/../com.atproto.server.updateEmail`],
      [`../xrpc/${readSelf}`],
      [""],
      // another account, another Space, another collection
      [get({ repo: BEN.did })],
      [get({ space: other.space })],
      [get(other)],
      [get({ space: SHARED })],
      [get({ space: chatsOf(ANNA.did), collection: CHAT })],
      [get({ collection: CHAT })],
      [get({ collection: "com.opendatingprotocol.intimate" })],
      [get({ collection: "constructor" })],
      [get({ space: "constructor" })],
      [get({ rkey: ".." })],
      [get({ rkey: "a/b" })],
      [list(other)],
      [list({ space: chatsOf(BEN.did), collection: CHAT })],
      [list({ space: chatsOf(ANNA.did) })],
      [list({ space: chatsOf(ANNA.did), repo: BEN.did, collection: CHAT })],
      [list({ limit: "1000" })],
      [list({ space: `at:space/${ANNA.did}/com.opendatingprotocol.intimateSpace/intimate-1` })],
      [put, putSelf(other)],
      [put, putSelf({ repo: BEN.did })],
      [put, putSelf({ space: chatsOf(ANNA.did), collection: CHAT })],
      [put, putSelf({ space: SHARED })],
      [put, putSelf({ record: { $type: LISTING } })],
      [put, putSelf({ record: null })],
      [put, putSelf({ rkey: 5 })],
      [`${put}?${query(SELF)}`, putSelf({ repo: BEN.did })],
      [`com.atproto.space.getBlob?${query({ ...other, cid: "bafkreiabc" })}`],
      [
        `com.atproto.space.getBlob?${query({ space: chatsOf(ANNA.did), repo: ANNA.did, cid: "bafkreiabc" })}`,
      ],
      [`com.atproto.space.getBlob?${query({ space: OWN, repo: ANNA.did, cid: "../a" })}`],
      [`com.atproto.space.getDelegationToken?${query({ space: OWN })}`],
      [`com.atproto.space.getDelegationToken?${query({ space: other.space })}`],
      ["com.atproto.repo.uploadBlob", { type: "text/html", body: "<script>" }],
      ["com.atproto.repo.uploadBlob", { type: "image/svg+xml", body: "<svg>" }],
      ["com.atproto.repo.uploadBlob", { type: "image/webp" }],
    ];
    await inWorld(
      () => {},
      async (world) => {
        const sealed = String((await open()).handle);
        for (const [call, sent = {}] of calls) {
          const response = await pass(world, call, { ...sent, handle: sealed });
          assertEquals(
            [response.status, await response.json()],
            [403, { error: "Refused", message: "Cherishly does not do this in your account." }],
            `${call} ${sent.body ?? ""}`,
          );
        }
        assertEquals(world.home, []);
        assertEquals(world.logs.length, calls.length, "each one is logged");
        const log = world.logs.join("\n");
        for (const word of ["did:", "example.test", "script", TOKEN, sealed])
          assert(!log.includes(word), `the log says ${word}`);
      },
    );
  },
);

Deno.test(
  "a handle works only for the login it was made for, unchanged, and not for long",
  async () => {
    const mine = {
      user: ANNA.id,
      did: ANNA.did,
      home: "home",
      token: TOKEN,
      until: Date.now() + 60_000,
    };
    const cases: [string, number, (world: World) => void, () => Promise<Pass>][] = [
      ["as it is", 200, () => {}, async () => ({ handle: await sealHandle(mine) })],
      [
        "somebody else's login",
        403,
        () => {},
        async () => ({ login: "ben", handle: await sealHandle(mine) }),
      ],
      [
        "nobody's login",
        401,
        () => {},
        async () => ({ login: "gone", handle: await sealHandle(mine) }),
      ],
      [
        "a login without a confirmed address",
        401,
        (world) => (world.confirmed = false),
        async () => ({ handle: await sealHandle(mine) }),
      ],
      ["no handle", 403, () => {}, () => Promise.resolve({ handle: "" })],
      [
        "one letter changed",
        403,
        () => {},
        async () => {
          const [iv, text = ""] = (await sealHandle(mine)).split(".");
          return { handle: `${iv}.${text[0] === "A" ? "B" : "A"}${text.slice(1)}` };
        },
      ],
      [
        "the stored password in its place",
        403,
        () => {},
        () =>
          Promise.resolve({
            handle: secret.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""),
          }),
      ],
      [
        "too old",
        401,
        () => {},
        async () => ({ handle: await sealHandle({ ...mine, until: Date.now() - 1 }) }),
      ],
      [
        "passed on to somebody else since",
        401,
        (world) => world.rows.shift(),
        async () => ({ handle: await sealHandle(mine) }),
      ],
      [
        "another account since",
        401,
        (world) => (world.rows[0]!.did = `did:plc:${"c".repeat(24)}`),
        async () => ({ handle: await sealHandle(mine) }),
      ],
      [
        "moved to another home since",
        401,
        (world) => (world.rows[0]!.home = "second"),
        async () => ({ handle: await sealHandle(mine) }),
      ],
      [
        "a password of the owner's own since",
        401,
        (world) => (world.rows[0]!.own_password_at = "2026-12-20"),
        async () => ({ handle: await sealHandle(mine) }),
      ],
    ];
    for (const [name, status, change, sent] of cases)
      await inWorld(change, async (world) => {
        const response = await pass(world, readSelf, await sent());
        await response.body?.cancel();
        assertEquals([response.status, world.home.length], [status, status === 200 ? 1 : 0], name);
      });
    // the account in the handle decides, not the one that is asked for
    await inWorld(
      () => {},
      async (world) => {
        const response = await pass(world, readSelf, {
          login: "ben",
          handle: await sealHandle({ ...mine, user: BEN.id, did: BEN.did }),
        });
        assertEquals([response.status, world.home.length], [403, 0]);
      },
    );
  },
);

Deno.test(
  "the home's refusals stay as they are, and a home that is away or has had enough says so",
  async () => {
    const cases: [() => Response, number, Value][] = [
      [
        () => json({ error: "RecordNotFound", message: "Could not locate record" }, 404),
        404,
        { error: "RecordNotFound", message: "Could not locate record" },
      ],
      [() => json({ error: "RepoNotFound" }, 400), 400, { error: "RepoNotFound" }],
      [() => new Response("<html>", { status: 502 }), 502, { error: "RequestFailed" }],
      [
        () => json({ error: "RateLimitExceeded" }, 429),
        429,
        {
          error: "too_many_requests",
          message: "Too many requests right now. Try again in a few minutes.",
        },
      ],
      [
        () => {
          throw new TypeError(`error sending request for url (${PDS}/xrpc/${readSelf})`);
        },
        503,
        {
          error: "HomeUnavailable",
          message: "Your profile could not be reached. Try again.",
        },
      ],
    ];
    for (const [answer, status, body] of cases)
      await inWorld(
        (world) => (world.answer = answer),
        async (world) => {
          const response = await pass(world, readSelf, {});
          assertEquals([response.status, await response.json()], [status, body]);
          assert(!world.logs.join().includes("did:"), "the log names nobody");
        },
      );
  },
);

Deno.test(
  "a file from the home stays what it is, and can only ever be a picture or a video",
  async () => {
    const call = `com.atproto.space.getBlob?${query({ space: OWN, repo: ANNA.did, cid: "bafkreiabc" })}`;
    for (const [type, shown] of [
      ["image/webp", "image/webp"],
      ["video/mp4", "video/mp4"],
      ["text/html", "application/octet-stream"],
    ])
      await inWorld(
        (world) => {
          world.answer = () =>
            new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": type! } });
        },
        async (world) => {
          const response = await pass(world, call, {});
          assertEquals(new Uint8Array(await response.arrayBuffer()), new Uint8Array([1, 2, 3]));
          assertEquals(response.headers.get("content-type"), shown);
          assertEquals(response.headers.get("x-content-type-options"), "nosniff");
          assertEquals(response.headers.get("cache-control"), "no-store");
        },
      );
  },
);

Deno.test(
  "a picture and a video keep the app's size limits, also when their length is not told or false",
  async () => {
    const whole = (size: number) => new Uint8Array(size);
    const inParts = (size: number) =>
      new ReadableStream<Uint8Array>({
        start(to) {
          for (let left = size; left > 0; left -= MB)
            to.enqueue(new Uint8Array(Math.min(left, MB)));
          to.close();
        },
      });
    const cases: [string, BodyInit, number][] = [
      ["image/webp", whole(MB), 200],
      ["image/webp", whole(MB + 1), 413],
      ["image/webp", inParts(MB + 1), 413],
      ["video/mp4", inParts(16 * MB), 200],
      ["video/webm", whole(16 * MB + 1), 413],
      ["video/webm", inParts(16 * MB + 1), 413],
    ];
    for (const [type, body, status] of cases)
      await inWorld(
        (world) => {
          world.answer = async (request) =>
            json({ blob: (await request.arrayBuffer()).byteLength });
        },
        async (world) => {
          const response = await pass(world, "com.atproto.repo.uploadBlob", { type, body });
          const said = await response.json();
          assertEquals(response.status, status, type);
          const limit = type.startsWith("video") ? "video under 16" : "picture under 1";
          if (status === 413)
            assertEquals(said, { error: "BlobTooLarge", message: `Use a ${limit} MB.` });
        },
      );
  },
);

Deno.test(
  "a refused upload is read to its end first, or the browser would never get the answer",
  async () => {
    const busy = (world: World) => {
      world.answer = async (request) => {
        await request.body?.cancel();
        return json({ error: "RateLimitExceeded" }, 429);
      };
    };
    const refused = (world: World) => {
      world.answer = async (request) => {
        const reader = request.body!.getReader();
        await reader.read();
        await reader.cancel();
        return json({ error: "InvalidMimeType" }, 400);
      };
    };
    const cases: [string, (world: World) => void, Pass, number][] = [
      ["a handle that was not made here", () => {}, { handle: "x.y" }, 403],
      ["a home that has had enough", busy, {}, 429],
      ["a home that does not want the file", refused, {}, 400],
      ["another kind of file", () => {}, { type: "text/html" }, 403],
    ];
    for (const [what, change, more, status] of cases)
      await inWorld(change, async (world) => {
        let left = 8;
        let ended = false;
        const body = new ReadableStream<Uint8Array>({
          pull(to) {
            if (left-- > 0) return to.enqueue(new Uint8Array(1000));
            ended = true;
            to.close();
          },
        });
        const call = { type: "video/mp4", body, ...more };
        const response = await pass(world, "com.atproto.repo.uploadBlob", call);
        assertEquals([response.status, ended], [status, true], what);
        await response.body?.cancel();
      });
  },
);

Deno.test("over a real connection a video passes through piece by piece, both ways", async () => {
  const video = crypto.getRandomValues(new Uint8Array(60_000));
  let firstPiece = () => {};
  const arrived = new Promise<void>((resolve) => (firstPiece = resolve));
  let stored = new Uint8Array();
  let type: string | null = null;
  const real = globalThis.fetch;
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, async (request) => {
    if (request.method === "GET")
      return new Response(stored, { headers: { "content-type": type! } });
    type = request.headers.get("content-type");
    const parts: Uint8Array[] = [];
    for await (const part of request.body!) {
      parts.push(part);
      firstPiece();
    }
    stored = new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer());
    return json({ blob: { size: stored.length } });
  });
  try {
    await inWorld(
      () => {},
      async (world) => {
        const inner = globalThis.fetch;
        globalThis.fetch = (input, init) => {
          const url = String(input instanceof Request ? input.url : input);
          return world.passing && url.startsWith(PDS)
            ? real(url.replace(PDS, `http://127.0.0.1:${server.addr.port}`), init)
            : inner(input, init);
        };
        // the rest is sent only once the home has the beginning: nothing here waits for the whole file
        const body = new ReadableStream<Uint8Array>({
          async start(to) {
            to.enqueue(video.slice(0, 20_000));
            await arrived;
            to.enqueue(video.slice(20_000));
            to.close();
          },
        });
        const up = await pass(world, "com.atproto.repo.uploadBlob", { type: "video/mp4", body });
        assertEquals([up.status, await up.json()], [200, { blob: { size: video.length } }]);
        assertEquals([stored, type], [video, "video/mp4"]);
        const place = query({ space: OWN, repo: ANNA.did, cid: "bafkreiabc" });
        const down = await pass(world, `com.atproto.space.getBlob?${place}`, {});
        assertEquals(new Uint8Array(await down.arrayBuffer()), video);
        assertEquals(down.headers.get("content-type"), "video/mp4");
      },
    );
  } finally {
    await server.shutdown();
  }
});

Deno.test("a browser may send the two headers, and asks for leave once an hour", async () => {
  const response = await handle(
    new Request("https://supabase.test/functions/v1/odp-managed", { method: "OPTIONS" }),
  );
  const allowed = response.headers.get("access-control-allow-headers") ?? "";
  assert(allowed.includes("x-account-handle") && allowed.includes("x-account-call"), allowed);
  assertEquals(response.headers.get("access-control-max-age"), "3600");
});
