// A member connects the dating account they already have (issue #331): only with a token that account
// signed itself, only to the login that asked, and never when somebody else here has it.
import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { P256Keypair, Secp256k1Keypair } from "@atproto/crypto";
import { createDelegationToken, spaceHostAud } from "@atproto/space";
import { ownerSpaceUri } from "../_shared/owner-spaces.ts";
import { OTHER_ACCOUNT, otherPerson, provenAccount } from "./connect-account.ts";
import { handle } from "./index.ts";

const MEMBER = "00000000-0000-4000-8000-0000000000a1";
const DID = "did:plc:abcdefghijklmnopqrstuvwx" as const;
const HOME = "https://pds.opendatingprotocol.com";
const ELSEWHERE = "https://home.somewhere.org";

type Signed = Parameters<typeof createDelegationToken>[0];
const signed = (keypair: Signed["keypair"], change: Partial<Signed> = {}) =>
  createDelegationToken({
    iss: DID,
    sub: ownerSpaceUri(DID) as Signed["sub"],
    aud: spaceHostAud(DID),
    keypair,
    ...change,
  });
const documentOf = (keypair: { did(): string }, host = HOME, did: string = DID) => ({
  id: did,
  verificationMethod: [
    {
      id: `${did}#atproto`,
      type: "Multikey",
      publicKeyMultibase: keypair.did().slice("did:key:".length),
    },
  ],
  service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: host }],
});

Deno.test(
  "only a token the account's own key signed for its own profile Space proves it",
  async () => {
    const [owner, stranger] = [await Secp256k1Keypair.create(), await P256Keypair.create()];
    const read = () => Promise.resolve(documentOf(owner));
    assertEquals(await provenAccount(await signed(owner), read), DID);

    const other = "did:plc:zzzzzzzzzzzzzzzzzzzzzzzz" as const;
    const refused: [string, unknown][] = [
      ["another key", await signed(stranger)],
      [
        "another member's Space",
        await signed(owner, { sub: ownerSpaceUri(other) as Signed["sub"] }),
      ],
      [
        "another Space of the same account",
        await signed(owner, {
          sub: `at:space/${DID}/com.opendatingprotocol.chatSpace/chats` as Signed["sub"],
        }),
      ],
      ["another home", await signed(owner, { aud: spaceHostAud(other) })],
      ["an old one", await signed(owner, { expiresInSec: -60 })],
      ["no token", undefined],
      ["not a token", "abc"],
      ["too long", "a".repeat(9000)],
    ];
    for (const [name, token] of refused) assertEquals(await provenAccount(token, read), null, name);
    assertEquals(
      await provenAccount(await signed(owner), () => Promise.resolve({ id: DID })),
      null,
    );
    // a directory that does not answer is not a wrong proof
    const token = await signed(owner);
    await assertRejects(() => provenAccount(token, () => Promise.reject(new Error("away"))));
  },
);

const PROFILE = "com.opendatingprotocol.profile";
const LISTING = "com.opendatingprotocol.listing";

type World = {
  keypair: P256Keypair;
  host: string;
  /** the address the home's name resolves to */
  address: string;
  /** the account this member connected */
  connected: string | null;
  household: string | null;
  connect: string;
  link: string;
};

async function inWorld(
  setup: Partial<World>,
  run: (
    ask: (body: Record<string, unknown>) => Promise<{ status: number; body: unknown }>,
    seen: { rpc: [string, unknown][]; hosts: Set<string>; writes: string[] },
    world: World,
  ) => Promise<void>,
) {
  const world: World = {
    keypair: await P256Keypair.create(),
    host: HOME,
    address: "203.0.114.7",
    connected: null,
    household: null,
    connect: "connected",
    link: "linked",
    ...setup,
  };
  const seen = { rpc: [] as [string, unknown][], hosts: new Set<string>(), writes: [] as string[] };
  const jwk = await crypto.subtle.exportKey(
    "jwk",
    (
      await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
      ])
    ).privateKey,
  );
  const env = {
    ODP_APP_JWK: JSON.stringify({ ...jwk, kid: "test" }),
    SUPABASE_URL: "https://db.test.invalid",
    SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: "fixture-public" }),
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: "fixture-service" }),
  };
  const old = Object.keys(env).map((key) => [key, Deno.env.get(key)] as const);
  const originalFetch = globalThis.fetch;
  const space = ownerSpaceUri(DID);
  const people = [{ id: "p_member", name: "Robin", age: 30, position: 0, joined: true }];
  for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
  globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(request.url);
    const one = (row: unknown) =>
      (request.headers.get("accept") ?? "").includes("vnd.pgrst.object")
        ? Response.json(row)
        : Response.json(row === null ? [] : [row]);
    if (url.hostname === "db.test.invalid") {
      const name = url.pathname.replace("/rest/v1/", "");
      if (name === "/auth/v1/user")
        return Response.json({
          id: MEMBER,
          aud: "authenticated",
          email: "member@test.invalid",
          email_confirmed_at: "2026-01-01T00:00:00Z",
          app_metadata: {},
          user_metadata: {},
          created_at: "2026-01-01T00:00:00Z",
        });
      if (name.startsWith("rpc/")) {
        const args = await request.json();
        seen.rpc.push([name.slice(4), args]);
        if (name === "rpc/connect_odp_account") return Response.json(world.connect);
        if (name === "rpc/link_odp_connected_profile") return Response.json(world.link);
        if (name === "rpc/odp_departed_keys") return Response.json([]);
        return Response.json(null);
      }
      if (request.method !== "GET") {
        const body = await request.json();
        seen.writes.push(`${request.method} ${name}`);
        if (name === "odp_member_links")
          seen.writes.push(`${body.person_id} is ${body.member_key}`);
        return Response.json([]);
      }
      if (name === "accounts")
        return one({
          person_id: "p_member",
          age: 30,
          adult_confirmed_at: "2026-01-01",
          consent_at: "2026-01-01",
        });
      if (name === "people" && url.searchParams.has("order")) return Response.json(people);
      if (name === "people" && url.searchParams.has("household_id")) return Response.json(people);
      if (name === "people")
        return world.household ? one({ household_id: world.household, position: 0 }) : one(null);
      if (name === "odp_connected_accounts")
        return one(world.connected ? { did: world.connected } : null);
      return one(null);
    }
    seen.hosts.add(url.hostname);
    if (url.hostname === "cloudflare-dns.com")
      return Response.json(
        url.searchParams.get("type") === "A" ? { Answer: [{ type: 1, data: world.address }] } : {},
      );
    if (url.hostname === "plc.directory")
      return Response.json(documentOf(world.keypair, world.host));
    if (url.pathname.endsWith("authorizeSpaceSync"))
      return Response.json({ credential: "read-credential" });
    if (url.pathname.endsWith("listRecords")) {
      const profile = url.searchParams.get("collection") === PROFILE;
      const value = profile
        ? {
            $type: PROFILE,
            kind: "couple",
            displayName: "Sam & Robin",
            people: [
              { memberKey: "sam", name: "Sam", age: 31, genders: [{ value: "Man" }] },
              { memberKey: "robin", name: "Robin", age: 30, genders: [{ value: "Woman" }] },
            ],
          }
        : {
            $type: LISTING,
            createdBy: "https://cherishly.love",
            profile: `${space}/${DID}/${PROFILE}/self`,
            status: "on",
            meet: [{ value: "Man" }],
            timing: { kind: "open" },
          };
      return Response.json({ records: [{ rkey: profile ? "self" : "3lzaaaaaaaaaa", value }] });
    }
    throw new Error(`Unexpected fixture request: ${request.method} ${url}`);
  };
  try {
    await run(
      async (body) => {
        const response = await handle(
          new Request("https://db.test.invalid/functions/v1/odp-bind", {
            method: "POST",
            headers: { authorization: "Bearer member-session", origin: "https://cherishly.love" },
            body: JSON.stringify(body),
          }),
        );
        return { status: response.status, body: await response.json() };
      },
      seen,
      world,
    );
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of old) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
}

Deno.test("a member without a profile here connects the account the token proves", async () => {
  await inWorld({}, async (ask, seen, world) => {
    const answer = await ask({
      operation: "connectAccount",
      delegationToken: await signed(world.keypair),
      // what a request adds is not believed
      did: "did:plc:zzzzzzzzzzzzzzzzzzzzzzzz",
      userId: "somebody-else",
    });
    assertEquals(answer.status, 200);
    const body = answer.body as { ok: boolean; did: string; clientId: string };
    assertEquals([body.ok, body.did], [true, DID]);
    assertEquals(
      body.clientId,
      "https://accounts.opendatingprotocol.com/v1/apps/cherishly/client-metadata.json",
    );
    assertEquals(seen.rpc, [["connect_odp_account", { p_user_id: MEMBER, p_did: DID }]]);
  });
});

Deno.test(
  "an account of somebody else, another account, and no proof are each refused",
  async () => {
    await inWorld({ connect: "other_person" }, async (ask, seen, world) => {
      const token = await signed(world.keypair);
      assertEquals(await ask({ operation: "connectAccount", delegationToken: token }), {
        status: 409,
        body: { code: "other_person", error: otherPerson() },
      });
      world.connect = "other_account";
      assertEquals(await ask({ operation: "connectAccount", delegationToken: token }), {
        status: 409,
        body: { code: "other_account", error: OTHER_ACCOUNT },
      });
      seen.rpc.length = 0;
      const forged = await signed(await P256Keypair.create());
      const refused = await ask({ operation: "connectAccount", delegationToken: forged });
      assertEquals(refused.status, 403);
      assertEquals(seen.rpc, [], "nothing is asked of the database without proof");
    });
  },
);

Deno.test("the server never talks to a private address for an account", async () => {
  await inWorld({ host: ELSEWHERE, address: "10.0.0.8" }, async (ask, seen, world) => {
    const token = await signed(world.keypair);
    assertEquals((await ask({ operation: "connectAccount", delegationToken: token })).status, 503);
    assertEquals([...seen.hosts], ["cloudflare-dns.com"]);
    assertEquals(seen.rpc, []);
  });
  for (const host of ["https://localhost", "https://10.0.0.8", "http://home.somewhere.org"])
    await inWorld({ host }, async (ask, seen, world) => {
      const token = await signed(world.keypair);
      assertEquals(
        (await ask({ operation: "connectAccount", delegationToken: token })).status,
        503,
        host,
      );
      assertEquals([...seen.hosts], ["cloudflare-dns.com", "plc.directory"], host);
      assertEquals(seen.rpc, [], host);
    });
});

Deno.test("the known homes are named for the chooser, without anything secret", async () => {
  await inWorld({}, async (ask) => {
    assertEquals(await ask({ operation: "accountHomes" }), {
      status: 200,
      body: {
        ok: true,
        homes: [
          {
            id: "open-dating",
            name: "An independent public home",
            url: HOME,
            clientId:
              "https://accounts.opendatingprotocol.com/v1/apps/cherishly/client-metadata.json",
          },
        ],
      },
    });
  });
});

Deno.test("a connected account's profile is linked to the person the member chose", async () => {
  const setup = { connected: DID, household: "hh_member" };
  await inWorld(setup, async (ask, seen) => {
    const answer = await ask({ operation: "bindOwner", ownerMemberKey: "robin" });
    assertEquals(answer, {
      status: 200,
      body: { ok: true, did: DID, spaceUri: ownerSpaceUri(DID) },
    });
    assertEquals(
      seen.rpc.find(([name]) => name === "link_odp_connected_profile"),
      [
        "link_odp_connected_profile",
        {
          p_user_id: MEMBER,
          p_household_id: "hh_member",
          p_did: DID,
          p_listing_uri: `${ownerSpaceUri(DID)}/${DID}/${LISTING}/3lzaaaaaaaaaa`,
        },
      ],
    );
    assertEquals(seen.writes.includes("p_member is robin"), true);
    assertEquals(seen.writes.includes("p_member is sam"), false);
    assertEquals(seen.writes.includes("POST odp_profile_links"), false);
  });
  await inWorld(setup, async (ask) => {
    assertEquals((await ask({ operation: "bindOwner" })).body, {
      error: "Choose which profile member is you before linking",
    });
  });
  await inWorld({ ...setup, link: "other_person" }, async (ask, seen) => {
    assertEquals(await ask({ operation: "bindOwner", ownerMemberKey: "robin" }), {
      status: 409,
      body: { code: "other_person", error: otherPerson() },
    });
    assertEquals(
      seen.writes.some((write) => write.endsWith("odp_profile_links")),
      false,
    );
  });
});
