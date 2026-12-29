import { assertEquals, assertMatch } from "jsr:@std/assert";
import { unzipSync } from "npm:fflate@0.8.4";
import {
  canonicalPolicy,
  LISTING_COLLECTION,
  ownerSpaceUri,
  PROFILE_COLLECTION,
} from "../_shared/owner-spaces.ts";
import { type Value } from "./assistant-home.ts";
import { handle, profileLease } from "./index.ts";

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
    /** the lease on the member's account; `refresh` is what odp-bind answers when asked to refresh Browse */
    server: { lease: string | null; refresh: () => Response; writes: number };
    interests: (people: Value) => Promise<Response>;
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
  const server = {
    lease: null as string | null,
    refresh: () => Response.json({ ok: true }),
    writes: 0,
  };
  const previous = new Map(Object.keys(env).map((name) => [name, Deno.env.get(name)]));
  const originalFetch = globalThis.fetch;
  const originalDelays = profileLease.delaysMs;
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
        case "/rest/v1/rpc/claim_odp_owner_migration":
          if (server.lease) return Response.json(null);
          return Response.json((server.lease = crypto.randomUUID()));
        case "/rest/v1/rpc/finish_odp_owner_migration":
          if ((await request.json()).p_claimed === server.lease) server.lease = null;
          return Response.json(null);
        case "/rest/v1/rpc/prepare_assistant_tag_write": {
          const { p_people } = await request.json();
          return Response.json({
            user_id: user,
            did,
            profile_uri: `${ownerSpaceUri(did)}/${did}/${PROFILE_COLLECTION}/self`,
            changes: p_people,
          });
        }
        case "/rest/v1/rpc/project_assistant_tag_write":
          return Response.json({ message: "Browse is busy" }, { status: 503 });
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
          } else {
            assertEquals(await request.json(), { operation: "refreshOwner" });
            // odp-bind works under the same lease, so nobody may hold it while asking
            if (server.lease)
              return Response.json({ error: "Your profile is updating." }, { status: 409 });
            return server.refresh();
          }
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
        // the address of a file is made of its bytes: the same file twice has the same one
        const cid =
          [...stored].find(([, old]) => b64(old) === b64(bytes))?.[0] ??
          `bafy-test-picture${stored.size || ""}`;
        stored.set(cid, bytes);
        return Response.json({
          blob: {
            $type: "blob",
            ref: { $link: cid },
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
          await new Promise((resolve) => setTimeout(resolve, 5));
          profile.current = data.record;
          server.writes += 1;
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
  const interests = (people: Value) =>
    handle(
      new Request(`${supabase}/functions/v1/odp-managed`, {
        method: "POST",
        body: JSON.stringify({ operation: "assistant-interests", key, people }),
      }),
    );
  try {
    await run({ media, row, profile, listings, appProfile, audits, signOuts, server, interests });
  } finally {
    globalThis.fetch = originalFetch;
    // a test may shorten the pauses, and the next one needs the real ones
    profileLease.delaysMs = originalDelays;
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

Deno.test(
  "the download address is the API's public one where the functions use another",
  async () => {
    await fixture(async ({ media, profile }) => {
      for (const publicUrl of ["https://api.walks.example.org", "https://api.walks.example.org/"]) {
        Deno.env.set("ODP_PUBLIC_API_URL", publicUrl);
        try {
          const { url } = (await (await media("download-profile")).json()) as { url: string };
          assertMatch(
            url,
            /^https:\/\/api\.walks\.example\.org\/functions\/v1\/odp-managed\?download=/,
          );
          // everything else, reading the archive too, goes on over the functions' own address
          const files = unzipSync(
            new Uint8Array(await (await handle(new Request(url))).arrayBuffer()),
          );
          assertEquals(
            JSON.parse(new TextDecoder().decode(files["profile.json"])),
            profile.current,
          );
        } finally {
          Deno.env.delete("ODP_PUBLIC_API_URL");
        }
      }
    });
  },
);

const picture = (n: number) => {
  const png = new Uint8Array(25);
  const header = new DataView(png.buffer);
  header.setUint32(0, 0x89504e47);
  header.setUint32(16, 128);
  header.setUint32(20, 128);
  png[24] = n;
  return `data:image/png;base64,${b64(png)}`;
};
const cids = (profile: { current: Value | null }) =>
  ((profile.current?.images ?? []) as Value[]).map(
    (item) => ((item.image as Value).ref as Value).$link,
  );

Deno.test("pictures added at the same time are all kept", async () => {
  await fixture(async ({ media, profile, server }) => {
    const answers = await Promise.all(
      [1, 2, 3].map((n) => media("add-picture", { source: picture(n) })),
    );
    assertEquals(
      answers.map(({ status }) => status),
      [200, 200, 200],
    );
    assertEquals(cids(profile).length, 3);
    assertEquals(new Set(cids(profile)).size, 3);
    assertEquals(server.lease, null);
  });
});

Deno.test("a saved picture is a success even when Browse cannot follow yet", async () => {
  await fixture(async ({ media, profile, server, audits }) => {
    server.refresh = () => Response.json({ error: "Your profile is updating." }, { status: 409 });
    const added = await media("add-picture", { source: picture(1) });
    assertEquals([added.status, (await added.json()).pictures.length], [200, 1]);
    // an assistant that asks again anyway, after a lost answer say, does not double it
    assertEquals((await media("add-picture", { source: picture(1) })).status, 200);
    assertEquals([cids(profile).length, server.writes], [1, 1]);
    assertEquals(audits, ["add-picture:succeeded", "add-picture:succeeded"]);
  });
});

Deno.test(
  "while somebody else changes the profile nothing is written, and the assistant may ask again",
  async () => {
    await fixture(async ({ media, profile, server, interests }) => {
      server.lease = "somebody else";
      profileLease.delaysMs = [1, 1];
      const refused = await media("add-picture", { source: picture(1) });
      assertEquals([refused.status, (await refused.json()).code], [409, "try_again"]);
      const tags = await interests([] as unknown as Value);
      assertEquals([tags.status, (await tags.json()).code], [409, "try_again"]);
      assertEquals([cids(profile), server.writes, server.lease], [[], 0, "somebody else"]);
    });
  },
);

Deno.test("interests and a picture changed at the same time are both kept", async () => {
  await fixture(async ({ media, profile, interests }) => {
    profile.current = {
      $type: PROFILE_COLLECTION,
      people: [{ memberKey: "fay", name: "Fay", interests: [{ value: "tea" }] }],
    };
    const [tags, added] = await Promise.all([
      interests([
        { memberKey: "fay", previous: ["tea"], interests: ["tea", "chess"] },
      ] as unknown as Value),
      media("add-picture", { source: picture(1) }),
    ]);
    // saved in the account: the copy here follows with the next refresh when it cannot at once
    assertEquals([tags.status, added.status], [200, 200]);
    assertEquals(cids(profile).length, 1);
    const [fay] = profile.current?.people as { interests: Value[] }[];
    assertEquals(
      fay?.interests.map(({ value }) => value),
      ["tea", "chess"],
    );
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
