import { assertEquals, assertMatch } from "jsr:@std/assert";
import { unzipSync } from "npm:fflate@0.8.2";
import {
  canonicalPolicy,
  LISTING_COLLECTION,
  ownerSpaceUri,
  PROFILE_COLLECTION,
} from "../_shared/owner-spaces.ts";
import { type Value } from "./assistant-home.ts";
import { handle } from "./index.ts";

const user = "11111111-1111-4111-8111-111111111111";
const person = "p_fay";
const did = "did:plc:abcdefghijklmnopqrstuvwx";
const supabase = "https://supabase.test";
const pds = "https://pds.example.test";
const key = "profile-test-key";
const secret = new Uint8Array(32).fill(7);
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

const state = {
  households: [
    {
      id: "hh_fay",
      kind: "single",
      display_name: "Fay",
      people: [{ id: person, name: "Fay", age: 30, genders: ["Woman"] }],
    },
  ],
  listings: [{ id: "li_fay", household_id: "hh_fay", status: "on", headline: "Fay in VR" }],
};

async function fixture(
  run: (data: {
    media: (operation: string, args?: Value) => Promise<Response>;
    row: { current: Value | null };
    profile: { current: Value | null };
    listings: Value[];
    appProfile: { exists: boolean };
    audits: string[];
    signOuts: string[];
  }) => Promise<void>,
) {
  const env = {
    SUPABASE_URL: supabase,
    SUPABASE_PUBLISHABLE_KEYS: '{"default":"fixture-public"}',
    SUPABASE_SECRET_KEYS: '{"default":"fixture-service"}',
    ODP_MANAGED_ENCRYPTION_KEY: b64(secret),
    ODP_HOMES: JSON.stringify({
      primary: "open-dating",
      defaultBackup: null,
      homes: [
        {
          id: "open-dating",
          name: "Test home",
          pdsUrl: pds,
          accountsUrl: "https://accounts.example.test",
          spaceUri: ownerSpaceUri(did),
          handleDomain: "example.test",
        },
      ],
    }),
  };
  const nonce = new Uint8Array(12);
  const aes = await crypto.subtle.importKey("raw", secret, "AES-GCM", false, ["encrypt"]);
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce },
    aes,
    new TextEncoder().encode(
      JSON.stringify({
        password: "fixture-password",
        recoveryKey: "fixture-recovery",
        recoveryDid: did,
      }),
    ),
  );
  const row = {
    current: {
      user_id: user,
      did,
      handle: "fay.example.test",
      encrypted_secret: `${b64(nonce)}.${b64(new Uint8Array(encrypted))}`,
    } as Value | null,
  };
  const profile = { current: { $type: PROFILE_COLLECTION, name: "Fay" } as Value | null };
  const appProfile = { exists: true };
  const listings: Value[] = [];
  const audits: string[] = [];
  const signOuts: string[] = [];
  const stored = new Map<string, Uint8Array>();
  const previous = new Map(Object.keys(env).map((name) => [name, Deno.env.get(name)]));
  const originalFetch = globalThis.fetch;
  for (const [name, value] of Object.entries(env)) Deno.env.set(name, value);
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === supabase) {
      switch (url.pathname) {
        case "/rest/v1/rpc/prepare_assistant_home_operation":
          assertEquals(await request.json(), {
            p_key: key,
            p_operation: expectedOperation,
          });
          return Response.json({
            user_id: user,
            person_id: person,
            email: "fay@example.test",
            email_confirmed_at: "2026-11-25T00:00:00Z",
          });
        case "/rest/v1/rpc/finish_assistant_home_operation": {
          const audit = await request.json();
          assertEquals(audit.p_user_id, user);
          assertEquals(audit.p_person_id, person);
          audits.push(`${audit.p_operation}:${audit.p_outcome}`);
          return Response.json(null);
        }
        case "/rest/v1/odp_connected_accounts":
          return Response.json([]);
        case "/rest/v1/odp_managed_accounts":
          assertEquals(url.searchParams.get("user_id"), `eq.${user}`);
          return Response.json(row.current);
        case "/rest/v1/rpc/assistant_view":
          assertEquals(await request.json(), { p_key: key });
          return Response.json({
            person_id: person,
            state: appProfile.exists ? state : { households: [], listings: [] },
          });
        case "/rest/v1/rpc/finish_wizard": {
          const body = await request.json();
          assertEquals(body.p_key, key);
          assertEquals(body.p_edit_listing_id, null);
          assertEquals(body.p_household.me.genders, ["Woman"]);
          assertEquals(body.p_listing.headline, "Fay in VR");
          appProfile.exists = true;
          return Response.json({ ...state.listings[0], posted_via: "assistant" });
        }
        case "/auth/v1/admin/generate_link":
          return Response.json({ hashed_token: "fixture-hash" });
        case "/auth/v1/verify":
          return Response.json({
            user: { id: user },
            access_token: "fixture-supabase-bearer",
            refresh_token: "fixture-refresh-token",
            expires_in: 3600,
          });
        case "/auth/v1/logout":
          signOuts.push(request.headers.get("authorization") ?? "");
          return new Response(null, { status: 204 });
        case "/functions/v1/odp-bind":
          assertEquals(request.headers.get("authorization"), "Bearer fixture-supabase-bearer");
          assertEquals(request.headers.get("origin"), "https://cherishly.love");
          if (expectedOperation === "create-profile") {
            const bind = await request.json();
            assertEquals(bind.operation, "bindOwner");
            assertEquals(typeof bind.ownerMemberKey, "string");
          } else assertEquals(await request.json(), { operation: "refreshOwner" });
          return Response.json({ ok: true });
      }
    }
    if (url.origin === "https://accounts.example.test" && url.pathname === "/v1/admit") {
      assertEquals(request.headers.get("authorization"), "Bearer fixture-supabase-bearer");
      assertEquals(await request.json(), { delegationToken: "fixture-delegation" });
      return Response.json({ ok: true });
    }
    if (url.origin === pds) {
      assertEquals(url.pathname.startsWith("/xrpc/"), true);
      if (url.pathname.endsWith("createSession")) {
        assertEquals(await request.json(), { identifier: did, password: "fixture-password" });
        return Response.json({ did, accessJwt: "fixture-pds-bearer" });
      }
      assertEquals(request.headers.get("authorization"), "Bearer fixture-pds-bearer");
      if (url.pathname.endsWith("getRecord")) {
        assertEquals(url.searchParams.get("space"), ownerSpaceUri(did));
        assertEquals(url.searchParams.get("repo"), did);
        assertEquals(url.searchParams.get("collection"), PROFILE_COLLECTION);
        assertEquals(url.searchParams.get("rkey"), "self");
        return profile.current
          ? Response.json({
              uri: `${ownerSpaceUri(did)}/${did}/${PROFILE_COLLECTION}/self`,
              value: profile.current,
            })
          : Response.json({ error: "RecordNotFound" }, { status: 404 });
      }
      if (url.pathname.endsWith("getSpace"))
        return Response.json({ space: ownerSpaceUri(did), policy: canonicalPolicy() });
      if (url.pathname.endsWith("getDelegationToken"))
        return Response.json({ token: "fixture-delegation" });
      if (url.pathname.endsWith("listRecords"))
        return Response.json({ records: listings.map((value) => ({ value })) });
      if (url.pathname.endsWith("getBlob")) {
        assertEquals(url.searchParams.get("space"), ownerSpaceUri(did));
        const bytes = stored.get(url.searchParams.get("cid")!);
        if (bytes) return new Response(new Uint8Array(bytes));
      }
      if (url.pathname.endsWith("uploadBlob")) {
        const bytes = new Uint8Array(await request.arrayBuffer());
        stored.set("bafy-test-picture", bytes);
        return Response.json({
          blob: {
            $type: "blob",
            ref: { $link: "bafy-test-picture" },
            mimeType: request.headers.get("content-type"),
            size: bytes.length,
          },
        });
      }
      if (url.pathname.endsWith("putRecord")) {
        const data = await request.json();
        assertEquals(data.space, ownerSpaceUri(did));
        assertEquals(data.repo, did);
        if (data.collection === LISTING_COLLECTION) listings.push(data.record);
        else {
          assertEquals(data.collection, PROFILE_COLLECTION);
          profile.current = data.record;
        }
        return Response.json({ ok: true });
      }
    }
    throw new Error(`Unexpected fixture request ${request.method} ${url}`);
  };
  let expectedOperation = "";
  const media = (operation: string, args: Value = {}) => {
    expectedOperation = operation;
    return handle(
      new Request(`${supabase}/functions/v1/odp-managed`, {
        method: "POST",
        headers: { origin: "https://caller.example.test" },
        body: JSON.stringify({ operation: `assistant-${operation}`, key, args }),
      }),
    );
  };
  try {
    await run({ media, row, profile, listings, appProfile, audits, signOuts });
  } finally {
    globalThis.fetch = originalFetch;
    for (const [name, value] of previous) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
}

Deno.test("the assistant edits an existing gallery and downloads its private archive", async () => {
  await fixture(async ({ media, audits, signOuts, profile }) => {
    assertEquals(await (await media("list-media")).json(), { ok: true, pictures: [], videos: [] });
    const png = new Uint8Array(24);
    const header = new DataView(png.buffer);
    header.setUint32(0, 0x89504e47);
    header.setUint32(16, 128);
    header.setUint32(20, 128);
    const added = await media("add-picture", {
      source: `data:image/png;base64,${b64(png)}`,
      picture_kind: "avatar",
    });
    assertEquals(added.status, 200);
    assertEquals((await added.json()).pictures, [
      {
        index: 0,
        kind: "avatar",
        alt: "Profile picture",
        cid: "bafy-test-picture",
      },
    ]);

    const reply = await media("download-profile");
    assertEquals(reply.status, 200);
    const address = await reply.json();
    assertEquals(Object.keys(address).sort(), ["expires_at", "ok", "url"]);
    assertMatch(address.url, /^https:\/\/supabase\.test\/functions\/v1\/odp-managed\?download=/);
    const download = await handle(new Request(address.url));
    assertEquals(download.status, 200);
    assertEquals(download.headers.get("content-type"), "application/zip");
    assertEquals(download.headers.get("cache-control"), "private, no-store");
    const files = unzipSync(new Uint8Array(await download.arrayBuffer()));
    assertEquals(files["blobs/bafy-test-picture"], png);
    assertEquals(JSON.parse(new TextDecoder().decode(files["profile.json"])), profile.current);

    const removed = await media("remove-media", { media: "picture", index: 0 });
    assertEquals(removed.status, 200);
    assertEquals((await removed.json()).pictures, []);
    assertEquals(profile.current?.picture, undefined);
    assertEquals(signOuts, ["Bearer fixture-supabase-bearer", "Bearer fixture-supabase-bearer"]);
    assertEquals(audits, [
      "list-media:succeeded",
      "add-picture:succeeded",
      "download-profile:succeeded",
      "remove-media:succeeded",
    ]);
    profile.current = null;
    const gone = await handle(new Request(address.url));
    assertEquals(gone.status, 404);
  });
});

Deno.test("an existing profile with an unavailable home is not reported as absent", async () => {
  await fixture(async ({ media, row, profile, appProfile, audits }) => {
    profile.current = null;
    let response = await media("download-profile");
    assertEquals(response.status, 409);
    assertEquals((await response.json()).code, "portable_edit_required");
    row.current = null;
    response = await media("list-media");
    assertEquals(response.status, 409);
    assertEquals((await response.json()).code, "portable_edit_required");
    appProfile.exists = false;
    response = await media("download-profile");
    assertEquals(response.status, 409);
    assertEquals((await response.json()).code, "no_profile");
    assertEquals(audits, [
      "download-profile:refused",
      "list-media:refused",
      "download-profile:refused",
    ]);
  });
});

Deno.test(
  "the first-profile operation writes its own listing and binds the portable profile",
  async () => {
    await fixture(async ({ media, profile, appProfile, listings, audits, signOuts }) => {
      profile.current = null;
      appProfile.exists = false;
      const response = await media("create-profile", {
        account: { kind: "single", genders: ["Woman"], partners: [] },
        listing: { headline: "Fay in VR" },
      });
      assertEquals(response.status, 200);
      assertEquals((await response.json()).profile.posted_via, "assistant");
      assertEquals(profile.current?.["$type"], PROFILE_COLLECTION);
      assertEquals(listings[0]?.profile, `${ownerSpaceUri(did)}/${did}/${PROFILE_COLLECTION}/self`);
      assertEquals(listings[0]?.headline, "Fay in VR");
      assertEquals(signOuts, ["Bearer fixture-supabase-bearer"]);
      assertEquals(audits, ["create-profile:succeeded"]);
    });
  },
);
