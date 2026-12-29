// The last joined member of a household whose profile link someone else made (who left, or whose
// account is gone) can still delete their own account: "retire" is not refused as "already has a
// portable identity" or "only the profile owner", and only the member's own identity is retired.
import { assertEquals } from "jsr:@std/assert";
import { handle } from "./index.ts";

const ID = "00000000-0000-4000-8000-000000000001";
const DID = "did:plc:lastmemberaaaaaaaaaaaaaa";
const AUTHOR_DID = "did:plc:formerauthoraaaaaaaaaaaa";

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

type Setup = {
  /** the caller's own portable identity, or none */
  managed: boolean;
  /** who made the household's profile link: null when that account is gone */
  author: string | null;
  joined: boolean;
  otherJoined: boolean;
  operation?: string;
  /** the identity the link names; null when the link has none yet */
  linkDid?: string | null;
};

async function sealedSecret() {
  const key = await crypto.subtle.importKey("raw", new Uint8Array(32).fill(7), "AES-GCM", false, [
    "encrypt",
  ]);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce },
      key,
      new TextEncoder().encode(
        JSON.stringify({ password: "p", recoveryKey: "k", recoveryDid: "did:key:z" }),
      ),
    ),
  );
  const b = (v: Uint8Array) => btoa(String.fromCharCode(...v));
  return `${b(nonce)}.${b(sealed)}`;
}

async function retireAs(setup: Setup) {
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
  const row = setup.managed
    ? {
        user_id: ID,
        did: DID,
        handle: "c-x.pds.opendatingprotocol.com",
        encrypted_secret: await sealedSecret(),
        home: "open-dating",
        backup_home: null,
        backup_enabled: false,
        backup_enrolled_at: null,
        directory_pending: false,
        sharing_mode: "cherishly-only",
        sharing_app_ids: ["cherishly"],
        sharing_client_ids: [],
      }
    : null;
  let policy: unknown = null;
  const seen = { cleared: [] as string[], deleted: [] as string[], withdrawn: 0, inactivated: 0, othersAsked: "" };
  globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const method = init?.method ?? "GET";
    if (url.hostname === "supabase.test") {
      if (url.pathname === "/auth/v1/user") {
        return json({
          id: ID,
          email: "member@example.invalid",
          email_confirmed_at: "2026-11-16T00:00:00Z",
        });
      }
      if (url.pathname === "/rest/v1/accounts") {
        return json({
          person_id: "person-1",
          age: 30,
          adult_confirmed_at: "2026-11-16T00:00:00Z",
          consent_at: "2026-11-16T00:00:00Z",
        });
      }
      if (url.pathname === "/rest/v1/people") {
        // the other joined members of the household, if any
        if (url.searchParams.get("joined") === "eq.true") {
          seen.othersAsked = url.search;
          return json(setup.otherJoined ? [{ id: "person-2" }] : []);
        }
        return json({ household_id: "household-1", joined: setup.joined });
      }
      if (url.pathname === "/rest/v1/odp_profile_links") {
        return json({
          household_id: "household-1",
          did: setup.linkDid === undefined ? AUTHOR_DID : setup.linkDid,
          author_user_id: setup.author,
          space_uri: null,
          legacy_profile_uri: null,
          legacy_listing_uri: null,
        });
      }
      if (url.pathname === "/rest/v1/odp_connected_accounts") return json([]);
      if (url.pathname === "/rest/v1/odp_managed_accounts" && method === "GET") {
        return url.searchParams.get("select") === "did"
          ? json(row ? { did: DID } : null)
          : json(row);
      }
      if (url.pathname === "/rest/v1/rpc/suspend_intimate_space_settings")
        return json("claim-intimate");
      if (url.pathname === "/rest/v1/rpc/prepare_intimate_space_settings") {
        return json({
          owner_did: row ? DID : null,
          source: null,
          legacy: null,
          pending_space_uri: null,
          cleanup_space_uris: [],
          tag_labels: null,
          profile_apps: null,
        });
      }
      if (
        url.pathname === "/rest/v1/rpc/clear_intimate_space_settings" ||
        url.pathname === "/rest/v1/rpc/release_intimate_space_write"
      )
        return json(null);
      if (url.pathname === "/rest/v1/rpc/claim_odp_owner_migration") return json("claim-1");
      if (url.pathname === "/rest/v1/rpc/hold_chat_copies") return json(true);
      if (url.pathname === "/rest/v1/rpc/begin_solo_account_deletion") return json(true);
      if (url.pathname === "/rest/v1/rpc/finish_odp_owner_migration") return json(null);
      if (url.pathname === "/rest/v1/rpc/inactivate_odp_profile") {
        seen.inactivated++;
        return json(null);
      }
    }
    if (url.hostname === "accounts.opendatingprotocol.com" && url.pathname === "/v1/withdraw") {
      seen.withdrawn++;
      return json({ ok: true });
    }
    if (url.hostname === "pds.opendatingprotocol.com") {
      if (url.pathname.endsWith("createSession"))
        return json({ did: DID, accessJwt: "short-lived-pds-token" });
      if (url.pathname.endsWith("getDelegationToken")) return json({ token: "space-delegation" });
      if (url.pathname.endsWith("clearRecords")) {
        seen.cleared.push(JSON.parse(String(init?.body)).repo);
        return json({ ok: true });
      }
      if (url.pathname.endsWith("deleteSpace")) {
        seen.deleted.push(JSON.parse(String(init?.body)).space);
        return json({});
      }
      if (url.pathname.endsWith("updateSpace")) {
        policy = JSON.parse(String(init?.body)).policy;
        return json({});
      }
      if (url.pathname.endsWith("getSpace")) return json({ policy });
      if (url.pathname.endsWith("updateEmail")) return json({});
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  };
  try {
    const response = await handle(
      new Request("https://supabase.test/functions/v1/odp-managed", {
        method: "POST",
        headers: { authorization: "Bearer cherishly-session" },
        body: JSON.stringify({ operation: setup.operation ?? "retire" }),
      }),
    );
    return { status: response.status, body: await response.json(), ...seen };
  } finally {
    globalThis.fetch = previousFetch;
    for (const [name, value] of old) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
}

Deno.test(
  "the last joined member retires their own identity although someone else made the link",
  async () => {
    for (const author of [null, "00000000-0000-4000-8000-000000000002"]) {
      const run = await retireAs({ managed: true, author, joined: true, otherJoined: false });
      assertEquals([run.status, run.body], [200, { ok: true, did: DID }], String(author));
      // only the member's own records are cleared, in their Space and the shared one
      assertEquals(run.cleared, [DID, DID]);
      assertEquals(run.deleted, [`at:space/${DID}/com.opendatingprotocol.chatSpace/chats`]);
      assertEquals(run.withdrawn, 1);
      assertEquals(run.othersAsked.includes("household_id=eq.household-1"), true);
      assertEquals(run.othersAsked.includes("id=neq.person-1"), true);
    }
  },
);

Deno.test(
  "the last joined member without a portable identity of their own is let through too",
  async () => {
    const run = await retireAs({ managed: false, author: null, joined: true, otherJoined: false });
    assertEquals([run.status, run.body], [200, { ok: true, did: null }]);
    assertEquals(run.cleared, []);
  },
);

Deno.test(
  "while another member is still joined, or for a member not joined, the link stays the author's",
  async () => {
    const another = await retireAs({
      managed: true,
      author: null,
      joined: true,
      otherJoined: true,
    });
    assertEquals(
      [another.status, another.body],
      [409, { error: "This profile already has a portable identity" }],
    );
    const notJoined = await retireAs({
      managed: true,
      author: null,
      joined: false,
      otherJoined: false,
    });
    assertEquals(notJoined.status, 409);
    assertEquals(notJoined.othersAsked, "", "a member not joined is not asked about");
    const noIdentity = await retireAs({
      managed: false,
      author: null,
      joined: true,
      otherJoined: true,
    });
    assertEquals(noIdentity.status, 409);
    // a link with no portable identity yet: the owner check refuses it
    const unpublished = await retireAs({
      managed: false,
      author: null,
      joined: true,
      otherJoined: true,
      linkDid: null,
    });
    assertEquals(
      [unpublished.status, unpublished.body],
      [403, { error: "Only the profile owner can retire it" }],
    );
    // only account deletion is let through: hiding the profile's sharing stays the author's
    const sharing = await retireAs({
      managed: true,
      author: null,
      joined: true,
      otherJoined: false,
      operation: "retire-sharing",
    });
    assertEquals(sharing.status, 409);
    assertEquals(sharing.othersAsked, "");
  },
);
