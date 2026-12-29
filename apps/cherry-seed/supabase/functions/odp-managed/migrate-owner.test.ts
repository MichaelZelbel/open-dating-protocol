import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { type SupabaseClient } from "@supabase/supabase-js";
import { canonicalPolicy, currentHome, LISTING_COLLECTION, ownerSpaceUri, PROFILE_COLLECTION } from "../_shared/owner-spaces.ts";
import { type OwnerLink, moveExistingOwner, removeOwnedProfileSource } from "./migrate-owner.ts";

const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const USER = "00000000-0000-4000-8000-000000000001";
const SPACE = ownerSpaceUri(DID);
const KEY = "2222222222222";
const profileUri = (space: string) => `${space}/${DID}/${PROFILE_COLLECTION}/self`;
const listingUri = (space: string) => `${space}/${DID}/${LISTING_COLLECTION}/${KEY}`;
const CID = "b" + "a".repeat(40);
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

Deno.test("owner migration verifies canonical profile, listing and media before rebind or legacy retirement", async () => {
  const privateKeys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const key = await crypto.subtle.exportKey("jwk", privateKeys.privateKey);
  const originalSecret = Deno.env.get("ODP_CHERISHLY_APP_JWK");
  Deno.env.set("ODP_CHERISHLY_APP_JWK", JSON.stringify({ ...key, kid: "migration-fixture" }));
  const originalFetch = globalThis.fetch;
  const profile = { $type: PROFILE_COLLECTION, name: "Synthetic profile",
    people: [{ memberKey: "example-person", interests: [{ value: "Chess" }] }],
    images: [{ image: { $type: "blob", ref: { $link: CID }, mimeType: "image/png", size: 2 } }] };
  const listing = { $type: LISTING_COLLECTION, profile: profileUri(currentHome().sharedSpace),
    createdBy: "https://cherishly.love", status: "on" };
  const records = new Map<string, unknown>([[profileUri(currentHome().sharedSpace), profile], [listingUri(currentHome().sharedSpace), listing]]);
  let row: OwnerLink = { household_id: "hh_fixture", did: DID, profile_uri: profileUri(currentHome().sharedSpace), listing_uri: listingUri(currentHome().sharedSpace),
    author_user_id: USER, space_uri: null, legacy_profile_uri: null, legacy_listing_uri: null };
  let verifiedMedia = false;
  let stopMedia = true;
  let stopDelete = true;
  let moved = false;
  let held = false;
  const widerPolicy = canonicalPolicy([currentHome().clientId, "https://peer.example/client.json"]);
  let policy: Record<string, unknown> = widerPolicy;
  let ignorePolicyChange = true;
  const admin = {
    from() {
      let update: Partial<OwnerLink> | null = null;
      return {
        select() { return this; },
        eq() { return this; },
        maybeSingle() { return Promise.resolve({ data: { ...row }, error: null }); },
        update(value: Partial<OwnerLink>) { update = value; return this; },
        then(resolve: (result: { error: null }) => void) { if (update) row = { ...row, ...update }; resolve({ error: null }); },
      };
    },
    rpc(name: string, args: Record<string, string>) {
      if (name === "claim_odp_owner_migration") {
        assertEquals(held, false);
        held = true;
        return { data: "fake-claim", error: null };
      }
      if (name === "finish_odp_owner_migration") {
        held = false;
        return { error: null };
      }
      assertEquals(name, "relink_odp_owner_space");
      assertEquals(verifiedMedia, true);
      assertEquals(records.has(profileUri(currentHome().sharedSpace)), true);
      row = { ...row, space_uri: args.p_space!, profile_uri: profileUri(SPACE), listing_uri: args.p_listing!,
        legacy_profile_uri: args.p_old_profile!, legacy_listing_uri: args.p_old_listing! };
      moved = true;
      return { data: true, error: null };
    },
  } as unknown as SupabaseClient;
  globalThis.fetch = async (url, init) => {
    const target = new URL(String(url));
    assertEquals(target.origin, "https://pds.opendatingprotocol.com");
    const route = target.pathname.split("/").at(-1);
    const inputs = init?.body ? JSON.parse(String(init.body)) : Object.fromEntries(target.searchParams.entries());
    const uri = `${inputs.space}/${inputs.repo}/${inputs.collection}/${inputs.rkey}`;
    if (route === "com.atproto.space.getSpace") return json({ space: SPACE, policy });
    if (route === "com.atproto.space.updateSpace") {
      assert(held);
      assertEquals(inputs.space, SPACE);
      assertEquals(inputs.policy, canonicalPolicy());
      if (!ignorePolicyChange) policy = inputs.policy;
      return json({ ok: true });
    }
    if (route === "com.atproto.space.getRecord") {
      const value = records.get(uri);
      return value ? json({ uri, value }) : json({ error: "RecordNotFound" }, 404);
    }
    if (route === "com.atproto.space.putRecord") {
      assert(held);
      assertEquals(policy, canonicalPolicy());
      records.set(uri, inputs.record);
      return json({ ok: true });
    }
    if (route === "com.atproto.space.authorizeSpaceSync") {
      assertEquals(inputs.space, SPACE);
      assertEquals(typeof inputs.clientAttestation, "string");
      return json({ credential: "test-only-space-credential" });
    }
    if (route === "com.atproto.space.getBlob") {
      assertEquals(inputs.space, SPACE);
      assertEquals(inputs.cid, CID);
      assertEquals(records.has(profileUri(SPACE)), true);
      assert((new Headers(init?.headers).get("authorization") ?? "").startsWith("Atproto-Space-Credential "));
      if (stopMedia) return json({ error: "BlobNotFound" }, 404);
      verifiedMedia = true;
      return new Response(new Uint8Array([1, 2]));
    }
    if (route === "com.atproto.space.deleteRecord") {
      assertEquals(moved, true);
      if (stopDelete) return json({ error: "Interrupted" }, 503);
      records.delete(uri);
      return json({ ok: true });
    }
    throw new Error("Unexpected migration fixture HTTP operation");
  };
  try {
    await assertRejects(() => moveExistingOwner(admin, row, DID, USER, "local-owner-token"), Error, "policy could not be confirmed");
    assertEquals(row.space_uri, null);
    assertEquals(records.has(profileUri(SPACE)), false);
    assertEquals(records.has(listingUri(SPACE)), false);
    ignorePolicyChange = false;
    policy = { ...canonicalPolicy(), allowedApps: [] };
    await assertRejects(() => moveExistingOwner(admin, row, DID, USER, "local-owner-token"), Error, "media");
    assertEquals(row.space_uri, null);
    assertEquals(records.has(profileUri(currentHome().sharedSpace)), true);
    stopMedia = false;
    await assertRejects(() => moveExistingOwner(admin, row, DID, USER, "local-owner-token"), Error, "Interrupted");
    assertEquals(row.space_uri, SPACE);
    assertEquals(row.legacy_profile_uri, profileUri(currentHome().sharedSpace));
    const updated = { ...profile, name: "Edited in the new Space after rebind" };
    records.set(profileUri(SPACE), updated);
    policy = widerPolicy;
    stopDelete = false;
    await moveExistingOwner(admin, row, DID, USER, "local-owner-token");
    assertEquals(row.legacy_profile_uri, null);
    assertEquals(row.legacy_listing_uri, null);
    assertEquals(records.has(profileUri(currentHome().sharedSpace)), false);
    assertEquals(records.has(listingUri(currentHome().sharedSpace)), false);
    assertEquals(records.get(profileUri(SPACE)), updated);
    assertEquals(records.get(listingUri(SPACE)), { ...listing, profile: profileUri(SPACE) });
    assertEquals(policy, widerPolicy);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalSecret === undefined) Deno.env.delete("ODP_CHERISHLY_APP_JWK");
    else Deno.env.set("ODP_CHERISHLY_APP_JWK", originalSecret);
  }
});

Deno.test("hiding a profile takes this app's listing out of the account and no other app's", async () => {
  const names = ["ODP_APP_ID", "ODP_APP_ORIGIN"];
  const before = names.map((name) => [name, Deno.env.get(name)] as const);
  const originalFetch = globalThis.fetch;
  const kept = new Map<string, unknown>();
  globalThis.fetch = (url, init) => {
    const target = new URL(String(url));
    const inputs = init?.body ? JSON.parse(String(init.body)) : Object.fromEntries(target.searchParams.entries());
    const path = `${inputs.collection}/${inputs.rkey}`;
    const route = target.pathname.split(".").at(-1);
    if (route === "listRecords")
      return Promise.resolve(json({ records: [...kept].filter(([key]) => key.startsWith(`${inputs.collection}/`))
        .map(([key, value]) => ({ rkey: key.split("/")[1], value })) }));
    if (route === "getRecord")
      return Promise.resolve(kept.has(path)
        ? json({ uri: `${inputs.space}/${inputs.repo}/${path}`, value: kept.get(path) }) : json({ error: "RecordNotFound" }, 404));
    if (route === "deleteRecord") { kept.delete(path); return Promise.resolve(json({})); }
    throw new Error(`Unexpected request: ${route}`);
  };
  const [cherishly, walks, former] = ["2222222222222", "3333333333333", "4444444444444"];
  const linkTo = (key: string) => `${SPACE}/${DID}/${LISTING_COLLECTION}/${key}`;
  const left = async (linked: string | null) => {
    kept.clear();
    kept.set(`${PROFILE_COLLECTION}/self`, { $type: PROFILE_COLLECTION, people: [] });
    for (const [key, createdBy] of [[cherishly, "https://cherishly.love"], [walks, "https://walks.example.org"], [former, "https://cherishly.love"]])
      kept.set(`${LISTING_COLLECTION}/${key}`, { $type: LISTING_COLLECTION, createdBy, profile: profileUri(SPACE) });
    await removeOwnedProfileSource(DID, "local-owner-token", linked);
    return [...kept.keys()].map((key) => key.split("/")[1]);
  };
  try {
    Deno.env.set("ODP_APP_ID", "walks");
    Deno.env.set("ODP_APP_ORIGIN", "https://walks.example.org");
    assertEquals(await left(null), [cherishly, former]);
    assertEquals(await left(linkTo(walks!)), [cherishly, former]);
    assertEquals(await left(linkTo(former!)), [cherishly]);
    // Cherishly's own rule is as it was: every listing with its address, whatever the link says
    for (const name of names) Deno.env.delete(name);
    assertEquals(await left(null), [walks]);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [name, value] of before)
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
  }
});
