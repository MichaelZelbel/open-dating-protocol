// A dating account the server must leave alone (issue #331): one the member connected themselves, or
// one whose owner chose a password of their own at its home. No second account is made, the password is
// not tried again, and every door says one plain sentence.
import { assertEquals } from "jsr:@std/assert";
import { OwnAccount } from "../_shared/own-account.ts";
import { handle } from "./index.ts";
import { ownerSpaceUri } from "../_shared/owner-spaces.ts";

const ID = "00000000-0000-4000-8000-000000000001";
const DID = "did:plc:ownaccountaaaaaaaaaaaaaa";
const HOME = "pds.opendatingprotocol.com";
const INTIMATE = `at:space/${DID}/com.opendatingprotocol.intimateSpace/intimate-${"a".repeat(32)}`;
const TO_THE_MEMBER =
  "You chose your own password for your account. Allow Cherishly again to keep your profile and chats up to date.";
const TO_AN_ASSISTANT =
  "The owner chose their own password for this dating account, so they need to open Cherishly and allow it again before you can change the profile.";

/** How the app asks for the account today (account-call.ts). */
const NOW = { handle: true };
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

async function sealedSecret() {
  const key = await crypto.subtle.importKey("raw", new Uint8Array(32).fill(7), "AES-GCM", false, [
    "encrypt",
  ]);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const secret = JSON.stringify({ password: "p", recoveryKey: "k", recoveryDid: "did:key:z" });
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce },
      key,
      new TextEncoder().encode(secret),
    ),
  );
  const b = (v: Uint8Array) => btoa(String.fromCharCode(...v));
  return `${b(nonce)}.${b(sealed)}`;
}

type Row = Record<string, unknown> | null;
type World = {
  /** the account Cherishly keeps for the member, or none */
  managed: Row;
  /** the account the member connected themselves, or none */
  connected: string | null;
  /** what the home answers to the sealed password */
  signIn: () => Response;
  /** what the home says about the account */
  repo: () => Response;
  /** the database refuses the new account because one was connected meanwhile */
  connectedMeanwhile: boolean;
  linked: boolean;
  /** one account has chat copies to write; how that ended is seen as "chats: ..." */
  chatsWait: boolean;
  /** every request that reached a home or changed the database */
  seen: string[];
};

const keptByCherishly = async (): Promise<Row> => ({
  user_id: ID,
  did: DID,
  handle: `c-x.${HOME}`,
  encrypted_secret: await sealedSecret(),
  home: "open-dating",
  backup_home: null,
  backup_enabled: false,
  backup_enrolled_at: null,
  directory_pending: false,
  sharing_mode: "cherishly-only",
  sharing_app_ids: ["cherishly"],
  sharing_client_ids: [],
  own_password_at: null,
});

async function inWorld(
  setup: Partial<World>,
  run: (
    ask: (operation: string, extra?: object) => Promise<{ status: number; body: unknown }>,
    world: World,
  ) => Promise<void>,
) {
  const world: World = {
    managed: null,
    connected: null,
    signIn: () => json({ did: DID, accessJwt: "short-lived-pds-token" }),
    repo: () => json({ did: DID, active: true }),
    connectedMeanwhile: false,
    linked: false,
    chatsWait: false,
    seen: [],
    ...setup,
  };
  const previousFetch = globalThis.fetch;
  const old = new Map<string, string | undefined>();
  const env: Record<string, string> = {
    SUPABASE_URL: "https://supabase.test",
    SUPABASE_PUBLISHABLE_KEYS: '{"default":"public-key"}',
    SUPABASE_SECRET_KEYS: '{"default":"service-key"}',
    ODP_MANAGED_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
  };
  for (const [name, value] of Object.entries(env)) {
    old.set(name, Deno.env.get(name));
    Deno.env.set(name, value);
  }
  globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const method = init?.method ?? "GET";
    const table = url.pathname.replace("/rest/v1/", "");
    if (url.hostname === "supabase.test") {
      if (url.pathname === "/auth/v1/user")
        return json({
          id: ID,
          email: "member@example.invalid",
          email_confirmed_at: "2026-11-16T00:00:00Z",
        });
      if (table === "accounts")
        return json({
          person_id: "person-1",
          age: 30,
          adult_confirmed_at: "2026-11-16T00:00:00Z",
          consent_at: "2026-11-16T00:00:00Z",
        });
      if (table === "people")
        return json({ household_id: world.linked ? "household-1" : null, joined: true });
      if (table === "odp_profile_links")
        return json({
          household_id: "household-1",
          did: DID,
          author_user_id: ID,
          space_uri: ownerSpaceUri(DID),
        });
      if (table === "odp_connected_accounts")
        return json(world.connected ? [{ did: world.connected }] : []);
      if (table === "odp_managed_accounts") {
        if (method === "GET") return json(world.managed ? [world.managed] : []);
        if (method === "POST") {
          world.seen.push("new account row");
          if (world.connectedMeanwhile) {
            world.connected = DID;
            return json({ code: "P0001", message: "own", hint: "own_account" }, 400);
          }
          return json(JSON.parse(String(init?.body)));
        }
        const patch = JSON.parse(String(init?.body)) as Record<string, unknown>;
        world.seen.push(`changed ${Object.keys(patch).join()}`);
        world.managed = { ...world.managed, ...patch };
        return json([]);
      }
      if (table === "rpc/suspend_intimate_space_settings") return json("claim-intimate");
      if (table === "rpc/begin_solo_account_deletion") return json(true);
      if (table === "rpc/prepare_intimate_space_settings")
        return json({
          owner_did: DID,
          source: { space_uri: INTIMATE, record_cid: "bafy", suspended: false },
          legacy: null,
          pending_space_uri: null,
          cleanup_space_uris: [],
          tag_labels: null,
          profile_apps: { sharing_mode: "cherishly-only", app_ids: ["cherishly"] },
        });
      if (table === "rpc/clear_intimate_space_settings" || table === "rpc/inactivate_odp_profile") {
        world.seen.push(table);
        return json(null);
      }
      if (table === "rpc/claim_chat_copies") {
        const claim = world.chatsWait ? { claim: "c", did: DID, entries: [], user_id: ID } : null;
        world.chatsWait = false;
        return json(claim && { ...claim, space: null });
      }
      if (table === "rpc/finish_chat_copies") {
        world.seen.push(`chats: ${JSON.parse(String(init?.body)).p_result}`);
        return json(true);
      }
      if (table === "rpc/release_intimate_space_write") return json(null);
      if (table === "rpc/finish_assistant_home_operation") return json(null);
      if (table === "rpc/prepare_assistant_home_operation")
        return json({
          user_id: ID,
          person_id: "person-1",
          email: "member@example.invalid",
          email_confirmed_at: "2026-11-16T00:00:00Z",
        });
      if (table === "rpc/prepare_assistant_tag_write")
        return json({
          user_id: ID,
          did: DID,
          profile_uri: `${ownerSpaceUri(DID)}/${DID}/com.opendatingprotocol.profile/self`,
          changes: [],
        });
    }
    if (url.hostname === HOME) {
      const operation = url.pathname.split(".").at(-1)!;
      world.seen.push(operation);
      if (operation === "createSession") return world.signIn();
      if (operation === "getRepoStatus") return world.repo();
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  };
  try {
    await run(async (operation, extra = {}) => {
      const response = await handle(
        new Request("https://supabase.test/functions/v1/odp-managed", {
          method: "POST",
          headers: { authorization: "Bearer cherishly-session" },
          body: JSON.stringify({ operation, ...extra }),
        }),
      );
      return { status: response.status, body: await response.json() };
    }, world);
  } finally {
    globalThis.fetch = previousFetch;
    for (const [name, value] of old) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
}

Deno.test("a member who connected their own account never gets one from Cherishly", async () => {
  await inWorld({ connected: DID }, async (ask, world) => {
    for (const operation of [
      "owner-session",
      "session",
      "set-backup",
      "profile-sharing",
      "export",
    ]) {
      assertEquals(await ask(operation, { enabled: true }), {
        status: 409,
        body: {
          code: "own_account",
          did: DID,
          error:
            "This dating account is your own. Allow Cherishly on this device to change it here.",
        },
      });
    }
    assertEquals((await ask("status")).body, { managed: false, did: DID });
    assertEquals(((await ask("home-settings")).body as { managed: boolean }).managed, false);
    assertEquals((await ask("intimate-view", { personIds: ["person-2"] })).body, {
      ok: true,
      tagsByPerson: {},
    });
    assertEquals(await ask("save-intimate-settings", { settings: { tags: [] } }), {
      status: 409,
      body: {
        code: "own_account",
        error: "Intimate tags cannot be changed for a dating account of your own yet.",
      },
    });
    // the app asks this with every page, so it is an answer and not an error
    assertEquals(await ask("intimate-settings"), {
      status: 200,
      body: {
        ok: false,
        code: "own_account",
        error: "Intimate tags cannot be changed for a dating account of your own yet.",
      },
    });
    assertEquals(world.seen, [], "no account row, no invite, no request to a home");
  });
});

Deno.test("another app's functions speak of that app, never of Cherishly", async () => {
  Deno.env.set("ODP_APP_NAME", "City Walks");
  try {
    await inWorld({ connected: DID }, async (ask) => {
      assertEquals(
        ((await ask("owner-session")).body as { error: string }).error,
        "This dating account is your own. Allow City Walks on this device to change it here.",
      );
    });
    assertEquals(
      new OwnAccount("own_password", null).forAssistant,
      "The owner chose their own password for this dating account, so they need to open City Walks and allow it again before you can change the profile.",
    );
  } finally {
    Deno.env.delete("ODP_APP_NAME");
  }
});

Deno.test("an account connected while the first one was being made wins", async () => {
  await inWorld({ connectedMeanwhile: true }, async (ask, world) => {
    const answer = await ask("owner-session", NOW);
    assertEquals(answer.status, 409);
    assertEquals((answer.body as { code: string }).code, "own_account");
    assertEquals(world.seen, ["new account row"], "nothing was made at the home");
  });
});

Deno.test("a busy home is not taken for a home without the account", async () => {
  // the account was made there, and the answer was lost before its DID was saved
  const managed = { ...(await keptByCherishly()), did: null, handle: `c-${ID.replaceAll("-", "").slice(0, 16)}.${HOME}` };
  const signIn = () => json({ error: "RateLimitExceeded" }, 429);
  await inWorld({ managed, signIn }, async (ask, world) => {
    assertEquals(await ask("owner-session", NOW), {
      status: 429,
      body: {
        code: "too_many_requests",
        error: "Too many requests right now. Try again in a few minutes.",
      },
    });
    assertEquals(world.seen, ["createSession"], "no invite is asked for and no second account made");
  });
});

const refusedPassword = () =>
  json({ error: "AuthenticationRequired", message: "Invalid identifier or password" }, 401);

Deno.test("an owner's own password is noticed once and never tried again", async () => {
  await inWorld(
    { managed: await keptByCherishly(), signIn: refusedPassword },
    async (ask, world) => {
      const expected = {
        status: 409,
        body: { code: "own_password", did: DID, error: TO_THE_MEMBER },
      };
      assertEquals(await ask("owner-session", NOW), expected);
      assertEquals(world.seen, ["createSession", "getRepoStatus", "changed own_password_at"]);
      assertEquals(typeof world.managed?.own_password_at, "string");
      assertEquals(typeof world.managed?.encrypted_secret, "string", "the stored row stays");
      world.seen.length = 0;
      assertEquals(await ask("owner-session", NOW), expected);
      assertEquals(world.seen, [], "the old password is not tried again");
      // connected again: the account is the member's own from now on
      world.connected = DID;
      assertEquals(((await ask("owner-session")).body as { code: string }).code, "own_account");
      assertEquals(world.seen, []);
    },
  );
});

Deno.test(
  "the writer of chat copies sets the same mark, and leaves the chats to the owner",
  async () => {
    await inWorld(
      { managed: await keptByCherishly(), signIn: refusedPassword, chatsWait: true },
      async (ask, world) => {
        assertEquals((await ask("copy-chats")).status, 202);
        assertEquals(world.seen, [
          "createSession",
          "getRepoStatus",
          "changed own_password_at",
          "chats: signed_out",
        ]);
        world.seen.length = 0;
        world.chatsWait = true;
        await ask("copy-chats");
        assertEquals(world.seen, ["chats: signed_out"], "the old password is not tried again");
      },
    );
  },
);

Deno.test(
  "a home that is away or no longer has the account is not a changed password",
  async () => {
    const cases: [string, Partial<World>][] = [
      ["busy", { signIn: () => json({ error: "InternalServerError" }, 500) }],
      ["too many tries", { signIn: () => json({ error: "RateLimitExceeded" }, 429) }],
      ["closed account", { signIn: () => json({ error: "AccountTakedown" }, 401) }],
      ["gone", { signIn: refusedPassword, repo: () => json({ error: "RepoNotFound" }, 400) }],
      [
        "inactive",
        {
          signIn: refusedPassword,
          repo: () => json({ did: DID, active: false, status: "deactivated" }),
        },
      ],
    ];
    for (const [name, setup] of cases) {
      await inWorld({ managed: await keptByCherishly(), ...setup }, async (ask, world) => {
        const status = name === "too many tries" ? 429 : 503;
        assertEquals((await ask("owner-session", NOW)).status, status, name);
        assertEquals(world.managed?.own_password_at, null, name);
      });
    }
  },
);

Deno.test(
  "a home that takes no more sign-ins for now is told as that, to the member and the assistant",
  async () => {
    const busy = {
      status: 429,
      body: {
        code: "too_many_requests",
        error: "Too many requests right now. Try again in a few minutes.",
      },
    };
    await inWorld(
      { managed: await keptByCherishly(), signIn: () => json({ error: "RateLimitExceeded" }, 429) },
      async (ask) => {
        assertEquals(await ask("owner-session", NOW), busy);
        assertEquals(await ask("assistant-list-media", { key: "assistant-key" }), busy);
        assertEquals(await ask("assistant-interests", { key: "assistant-key" }), busy);
      },
    );
  },
);

Deno.test("an assistant hears why it cannot change the profile", async () => {
  await inWorld({ managed: await keptByCherishly(), signIn: refusedPassword }, async (ask) => {
    const refused = { status: 409, body: { code: "own_password", error: TO_AN_ASSISTANT } };
    assertEquals(await ask("assistant-interests", { key: "assistant-key" }), refused);
    assertEquals(await ask("assistant-interests", { key: "assistant-key" }), refused);
    assertEquals(await ask("assistant-list-media", { key: "assistant-key" }), refused);
    assertEquals(await ask("assistant-home-settings", { key: "assistant-key" }), refused);
  });
  await inWorld({ connected: DID }, async (ask, world) => {
    assertEquals(await ask("assistant-list-media", { key: "assistant-key" }), {
      status: 409,
      body: {
        code: "own_account",
        error:
          "This profile is kept in the owner's own dating account, so only they can change it, in Cherishly on their own device.",
      },
    });
    assertEquals(world.seen, []);
  });
});

Deno.test(
  "a member with their own account can leave without the server signing in to it",
  async () => {
    await inWorld({ connected: DID, linked: true }, async (ask, world) => {
      assertEquals(await ask("retire"), {
        status: 200,
        body: { ok: true, did: DID, own: "own_account", ownSpaces: [INTIMATE], copyLeft: false },
      });
      assertEquals(world.seen, ["rpc/clear_intimate_space_settings", "rpc/inactivate_odp_profile"]);
    });
    const managed = { ...(await keptByCherishly()), own_password_at: "2026-12-23T00:00:00Z" };
    await inWorld({ managed, linked: true }, async (ask, world) => {
      assertEquals((await ask("retire")).status, 200);
      assertEquals(world.seen, ["rpc/clear_intimate_space_settings", "rpc/inactivate_odp_profile"]);
      world.seen.length = 0;
      assertEquals((await ask("intimate-retire")).body, { ok: true, ownSpaces: [INTIMATE] });
      assertEquals(world.seen, ["rpc/clear_intimate_space_settings"]);
    });
  },
);
