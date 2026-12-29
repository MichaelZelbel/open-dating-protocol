// Every request to a home goes through homeFetch: it carries the home's key past the limits on sign-in,
// never gives that key to another address, and turns "too many requests" into words for the member.
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "jsr:@std/assert@1";
import { HOME_BUSY, HomeBusy, homeFetch } from "./home-fetch.ts";
import { homeConfig } from "./homes.ts";
import { ownPasswordChosen } from "./own-account.ts";
import { ownerSpaceGrant, pdsJson, withHome } from "./owner-spaces.ts";

const KEY = "made-up-key-for-tests-0123456789-abcdef";
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const HOME = "https://pds.first.test";
const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
  "sign",
]);
const appJwk = { ...(await crypto.subtle.exportKey("jwk", pair.privateKey)), kid: "test" };
const home = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Home ${id}`,
  pdsUrl: `https://pds.${id}.test`,
  handleDomain: `${id}.test`,
  accountsUrl: `https://accounts.${id}.test`,
  spaceUri: `at:space/${DID}/com.opendatingprotocol.datingSpace/main`,
  appJwk,
  ...extra,
});
const homes = (...list: Record<string, unknown>[]) =>
  JSON.stringify({ primary: list[0]!.id, defaultBackup: null, homes: list });

/** Runs with these homes set; `sent` is every request that would leave this server. */
async function withHomes(
  raw: string,
  run: (sent: { url: string; key: string | null; init: RequestInit }[]) => Promise<void>,
  reply: () => Response = () => Response.json({ credential: "read", did: DID, active: true }),
) {
  const before = Deno.env.get("ODP_HOMES");
  const original = globalThis.fetch;
  const sent: { url: string; key: string | null; init: RequestInit }[] = [];
  Deno.env.set("ODP_HOMES", raw);
  globalThis.fetch = (input, init = {}) => {
    const request = new Request(input as RequestInfo, init);
    sent.push({ url: request.url, key: request.headers.get("x-ratelimit-bypass"), init });
    return Promise.resolve(reply());
  };
  try {
    await run(sent);
  } finally {
    globalThis.fetch = original;
    if (before === undefined) Deno.env.delete("ODP_HOMES");
    else Deno.env.set("ODP_HOMES", before);
  }
}

Deno.test("a home's key goes to that home's own address and nowhere else", async () => {
  await withHomes(homes(home("first", { rateLimitKey: KEY }), home("second")), async (sent) => {
    await homeFetch(`${HOME}/xrpc/a`, { headers: { authorization: "Bearer t" } });
    await homeFetch(new URL(`${HOME}/xrpc/a`), { headers: new Headers({ accept: "x" }) });
    for (const url of [
      "https://pds.second.test/xrpc/a",
      "https://accounts.first.test/v1/apps",
      "https://pds.first.test:8443/xrpc/a",
      "http://pds.first.test/xrpc/a",
      "https://pds.first.test.example.com/xrpc/a",
      "https://members-own-home.test/xrpc/a?next=https://pds.first.test/",
    ])
      await homeFetch(url);
    assertEquals(
      sent.map((item) => item.key),
      [KEY, KEY, null, null, null, null, null, null],
    );
    // the caller's own headers stay, and a header it brings along never decides
    assertEquals(new Headers(sent[0]!.init.headers).get("authorization"), "Bearer t");
    await homeFetch("https://pds.second.test/xrpc/a", { headers: { "x-ratelimit-bypass": KEY } });
    assertEquals(sent.at(-1)!.key, null);
  });
});

Deno.test("no redirect is followed with the key, and no call waits without end", async () => {
  await withHomes(homes(home("first", { rateLimitKey: KEY })), async (sent) => {
    await homeFetch(`${HOME}/xrpc/a`, { redirect: "follow" });
    assertEquals(sent[0]!.init.redirect, "error");
    assert(sent[0]!.init.signal instanceof AbortSignal);
  });
});

Deno.test("without the field nothing is added", async () => {
  await withHomes(homes(home("first")), async (sent) => {
    await homeFetch(`${HOME}/xrpc/a`, { method: "POST", body: "{}" });
    assertEquals([sent[0]!.key, sent[0]!.init.method, sent[0]!.init.body], [null, "POST", "{}"]);
  });
});

Deno.test(
  "a key that is too short or cannot be sent is a clear configuration error that does not print it",
  () => {
    for (const rateLimitKey of [
      "short",
      "x".repeat(31),
      `${"x".repeat(40)}\n`,
      `${"x".repeat(20)} ${"x".repeat(20)}`,
      5,
      null,
    ]) {
      const error = assertThrows(
        () => homeConfig(homes(home("first", { rateLimitKey }))),
        Error,
        "Home first needs a rateLimitKey of at least 32 characters",
      );
      if (typeof rateLimitKey === "string") assert(!error.message.includes(rateLimitKey));
    }
    assertEquals(homeConfig(homes(home("first", { rateLimitKey: KEY }))).primary.rateLimitKey, KEY);
  },
);

Deno.test("the shared helpers sign in, read and ask with the key", async () => {
  await withHomes(homes(home("first", { rateLimitKey: KEY })), async (sent) => {
    const { endpoints } = homeConfig().primary;
    await withHome(endpoints, () => pdsJson("com.atproto.space.getRecord", "t", {}));
    await withHome(endpoints, () => ownerSpaceGrant(DID));
    const { HomeRefusal } = await import("./own-account.ts");
    const update = {
      update: () => update,
      eq: () => update,
      is: () => Promise.resolve({ error: null }),
    };
    await ownPasswordChosen(
      { from: () => update } as never,
      { user_id: "u", did: DID, handle: "h" },
      HOME,
      new HomeRefusal(401, "AuthenticationRequired", "createSession"),
    );
    assertEquals(
      sent.map((item) => item.key),
      [KEY, KEY, KEY],
    );
  });
});

Deno.test(
  "a home that has had enough says so in words, never as a missing account or a wrong password",
  async () => {
    await withHomes(
      homes(home("first")),
      async () => {
        const error = await assertRejects(() => homeFetch(`${HOME}/xrpc/a`), HomeBusy, HOME_BUSY);
        assertEquals([error.status, error.code], [429, "too_many_requests"]);
        assertEquals(HOME_BUSY, "Too many requests right now. Try again in a few minutes.");
        assertStringIncludes(error.stack ?? "", "HomeBusy");
      },
      () => Response.json({ error: "RateLimitExceeded" }, { status: 429 }),
    );
  },
);

// ---------------------------------------------------------------------------------------------------

/** What each file may ask with a plain `fetch`: addresses that are no home. */
const NOT_A_HOME: Record<string, string[]> = {
  "_shared/home-fetch.ts": ["url, {"],
  "_shared/did-document.ts": ["didUrl,"],
  "_shared/delete-as-person.ts": ["`${url}/functions/v1/odp-managed`"],
  "_shared/owner-spaces.ts": ["`${home.accounts}/v1/apps`"],
  "odp-bind/homes.ts": ["`${home.accounts}/v1/profile-directory?${query}`"],
  "odp-bind/index.ts": [
    "`${sharedSpaceHome().accounts}/v1/space/changes?${q}`",
    "`${sharedSpaceHome().accounts}/v1/space/credential`",
  ],
  "odp-bind/security.ts": ["`https://cloudflare-dns.com/dns-query?${q}`"],
  "odp-managed/assistant-home.ts": ["url, {"],
  "odp-managed/index.ts": [
    "`${currentHome().accounts}${path}`",
    "`${plcDirectory()}/${did}`",
    "`${url}/functions/v1/odp-bind`",
  ],
  "odp-managed/standby.ts": [
    "`${svc.url}/v1/standby${path}`",
    "`${plcDirectory()}/${did}/data`",
    "expect.standbyClientId,",
  ],
};
const functions = new URL("../", import.meta.url);

async function* sources(folder: URL): AsyncGenerator<{ name: string; text: string }> {
  for await (const entry of Deno.readDir(folder)) {
    const at = new URL(entry.name + (entry.isDirectory ? "/" : ""), folder);
    if (entry.isDirectory) yield* sources(at);
    else if (/\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name))
      yield {
        name: at.pathname.slice(functions.pathname.length),
        text: await Deno.readTextFile(at),
      };
  }
}

Deno.test("no function asks a home past homeFetch", async () => {
  const wrong: string[] = [];
  for await (const { name, text } of sources(functions)) {
    const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
    const talksToHomes = /^(odp-bind|odp-managed|_shared)\//.test(name);
    // a call: `fetch(`, `(options.fetch ?? fetch)(`; not `homeFetch(` or `options.fetch(`
    for (const { index } of code.matchAll(/(?<![\w.])fetch\s*\(\s*|(?<=\?\? fetch\))\(\s*/g)) {
      const start = code.indexOf("(", index) + 1;
      const asked = code.slice(start, start + 160).trimStart();
      const allowed = talksToHomes
        ? (NOT_A_HOME[name] ?? []).some((known) => asked.startsWith(known))
        : !/^[^;]*?(pdsUrl|\/xrpc\/)/.test(asked);
      if (!allowed) wrong.push(`${name}: fetch(${asked.split("\n")[0]}`);
    }
    // `fetch` handed on as a value ends up asking whatever it is given
    if (talksToHomes && /(=|\?\?|\(|,)\s*fetch\s*[,);]/.test(code))
      wrong.push(`${name}: hands on fetch`);
  }
  assertEquals(
    wrong,
    [],
    "Use homeFetch (_shared/home-fetch.ts) for a home; name any other address in NOT_A_HOME",
  );
});
