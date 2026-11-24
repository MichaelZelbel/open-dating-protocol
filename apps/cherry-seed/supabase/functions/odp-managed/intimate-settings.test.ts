import { currentHome } from "../_shared/owner-spaces.ts";
import { assert, assertEquals, assertRejects } from "jsr:@std/assert";
import { type SupabaseClient } from "@supabase/supabase-js";
import { type Value } from "../_shared/owner-spaces.ts";
import { ownerIntimateSettings, retireIntimateSettings, viewIntimateTags } from "./intimate-settings.ts";
import { intimateSpaceUri, type IntimateSettings } from "./intimate-space.ts";

const AUTHOR = "did:plc:abcdefghijklmnopqrstuvwx";
const READER = "did:plc:bbcdefghijklmnopqrstuvwx";
const UID = "author-fixture";
const RID = "reader-fixture";
const PERSON = "p_fixture";
const COLLECTION = "com.opendatingprotocol.intimateProfile";
const SOURCE = `${AUTHOR}/${COLLECTION}/self`;
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { "content-type": "application/json" },
});

Deno.test("intimate settings rotate before saving, preserve recovery after a partial write, and require reader and app proofs", async () => {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const oldJwk = Deno.env.get("ODP_CHERISHLY_APP_JWK");
  Deno.env.set("ODP_CHERISHLY_APP_JWK", JSON.stringify({ ...(await crypto.subtle.exportKey("jwk", keys.privateKey)), kid: "fixture" }));
  const oldFetch = globalThis.fetch;
  const openAuthor = () => Promise.resolve({ did: AUTHOR, token: "author-token" });
  const openReader = () => Promise.resolve({ did: READER, token: "reader-token" });
  const policies = new Map<string, Value>();
  const records = new Map<string, { uri: string; cid: string; value: IntimateSettings }>();
  const formerAddresses = new Set<string>();
  let pending: string | null = null;
  let cleanup: string[] = [];
  let source: { space_uri: string; record_cid: string; suspended: boolean } | null = null;
  let legacy: Value | null = { tags: ["dominant"], show: true, visibility: "reciprocal", appIds: ["cherishly"] };
  let held = false;
  let failCommit = false;
  let failNewWrite = false;
  let allowReader = true;
  let grantCalls = 0;

  const result = (data: unknown) => ({ data, error: null });
  const admin = {
    // no one in this test lives on another home: owners are looked up and none is found
    from: () => ({ select: () => ({ in: () => Promise.resolve({ data: [], error: null }) }) }),
    rpc(name: string, body: Value) {
      assertEquals(body.p_user_id ?? body.p_reader_user_id, name === "intimate_space_read_targets" ? RID : UID);
      switch (name) {
        case "prepare_intimate_space_settings":
          return result({ owner_did: AUTHOR, source, legacy, pending_space_uri: pending, cleanup_space_uris: cleanup,
            tag_labels: (body.p_settings as IntimateSettings | undefined)?.tags.map((id) => ({ id, label: id.toUpperCase() })) ?? null,
            profile_apps: { sharing_mode: "selected", app_ids: ["cherishly", "peer"] } });
        case "suspend_intimate_space_settings":
          assert(!held);
          held = true;
          if (source) source.suspended = true;
          return result("claim");
        case "stage_intimate_space_write":
          assert(held);
          assertEquals(body.p_expected_pending, pending);
          if (pending) cleanup = [...cleanup, pending];
          pending = String(body.p_space_uri);
          assert(!formerAddresses.has(pending));
          formerAddresses.add(pending);
          return result(null);
        case "finish_intimate_space_settings": {
          assert(held);
          assertEquals(body.p_space_uri, pending);
          const stored = records.get(String(pending));
          assert(stored);
          assertEquals(body.p_record_cid, stored.cid);
          for (const obsolete of body.p_deleted_space_uris as string[]) {
            assert(!records.has(obsolete));
            assert(!policies.has(obsolete));
          }
          if (failCommit) return { data: null, error: { message: "fixture commit interrupted" } };
          source = { space_uri: String(pending), record_cid: stored.cid, suspended: false };
          legacy = null;
          cleanup = [];
          pending = null;
          return result(null);
        }
        case "release_intimate_space_write":
          held = false;
          return result(null);
        case "intimate_space_read_targets":
          assertEquals(body.p_app_id, "cherishly");
          assertEquals(body.p_target_people, [PERSON]);
          return result(source && !source.suspended && records.get(source.space_uri)?.value.visibility !== "nobody"
            ? [{ ...source, person_id: PERSON, owner_did: AUTHOR }] : []);
        case "clear_intimate_space_settings":
          assert(held);
          assertEquals(records.size, 0);
          source = null;
          pending = null;
          cleanup = [];
          return result(null);
        default: throw new Error(`Unexpected intimate fixture RPC ${name}`);
      }
    },
  } as unknown as SupabaseClient;

  globalThis.fetch = (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "accounts.opendatingprotocol.com") return Promise.resolve(json({ apps: [
      { id: "cherishly", name: "Cherishly", clientId: currentHome().clientId },
      { id: "peer", name: "Peer app", clientId: "https://peer.example/client.json" },
    ] }));
    assertEquals(url.hostname, "pds.opendatingprotocol.com");
    const endpoint = url.pathname.split(".").at(-1);
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : Object.fromEntries(url.searchParams.entries());
    const space = body.space ?? (body.skey ? intimateSpaceUri(AUTHOR, body.skey) : "");
    const row = records.get(space);
    switch (endpoint) {
      case "createSpace":
        assert(held);
        assertEquals(headers.get("authorization"), "Bearer author-token");
        assert(!policies.has(space));
        policies.set(space, body.policy);
        return Promise.resolve(json({ space }));
      case "getSpace":
        return Promise.resolve(policies.has(space) ? json({ space, policy: policies.get(space) }) : json({ error: "SpaceNotFound" }, 404));
      case "putRecord": {
        assert(held);
        assertEquals(body.rkey, "self");
        assertEquals(body.collection, COLLECTION);
        assert(body.record.tagLabels.every((entry: { id: string; label: string }) => entry.label === entry.id.toUpperCase()));
        assertEquals(policies.get(space)?.$type, body.record.visibility === "nobody"
          ? "com.atproto.personalspace.policy" : "com.atproto.managedspace.policy");
        assert(!records.has(space));
        if (failNewWrite) return Promise.resolve(json({ error: "FixtureInterrupted" }, 503));
        const stored = { uri: `${space}/${SOURCE}`, cid: `b${"a".repeat(38)}${"bcdefghij"[formerAddresses.size]!}`, value: body.record };
        records.set(space, stored);
        return Promise.resolve(json({ uri: stored.uri, cid: stored.cid }));
      }
      case "getRecord":
        assertEquals(headers.get("authorization"), "Bearer author-token");
        return Promise.resolve(row ? json(row) : json({ error: "RecordNotFound" }, 404));
      case "deleteRecord":
        assert(held);
        records.delete(space);
        return Promise.resolve(json({}));
      case "deleteSpace":
        assert(!records.has(space));
        policies.delete(space);
        return Promise.resolve(json({}));
      case "getDelegationToken":
        assertEquals(headers.get("authorization"), "Bearer reader-token");
        return Promise.resolve(json({ token: "reader-scoped-proof" }));
      case "authorizeSpaceSync":
        grantCalls++;
        assertEquals(body.delegationToken, "reader-scoped-proof");
        assertEquals(String(body.clientAttestation).split(".").length, 3);
        return Promise.resolve(allowReader ? json({ credential: "read-credential" }) : json({ error: "AuthRequired" }, 403));
      case "listRecords":
        assertEquals(body.limit, "2");
        assertEquals(body.repo, AUTHOR);
        assertEquals(body.collection, COLLECTION);
        assert(headers.get("authorization")?.startsWith("Atproto-Space-Credential "));
        return Promise.resolve(json({ records: row ? [{ collection: COLLECTION, rkey: "self", cid: row.cid, value: row.value }] : [] }));
      default: throw new Error(`Unexpected intimate fixture endpoint ${endpoint}`);
    }
  };

  const activeSpace = () => (source as { space_uri: string } | null)?.space_uri;
  try {
    const migrated = await ownerIntimateSettings(admin, UID, openAuthor, false, null, true);
    assertEquals(migrated.settings.visibility, "reciprocal");
    assertEquals(legacy, null);
    const first = activeSpace();
    assert(first);
    allowReader = false;
    assertEquals((await viewIntimateTags(admin, RID, openReader, [PERSON])).tagsByPerson, {});
    allowReader = true;
    assertEquals((await viewIntimateTags(admin, RID, openReader, [PERSON])).tagsByPerson, { [PERSON]: ["dominant"] });
    const matches = { tags: ["submissive"], show: true, visibility: "matches", appIds: ["cherishly", "peer"] };
    failCommit = true;
    await assertRejects(() => ownerIntimateSettings(admin, UID, openAuthor, true, matches, true), Error, "confirmed");
    assert(!records.has(first));
    const pendingWithChanges = String(pending);
    assertEquals(records.get(pendingWithChanges)?.value.tags, ["submissive"]);
    assertEquals((await viewIntimateTags(admin, RID, openReader, [PERSON])).tagsByPerson, {});
    const hidden = { tags: ["switch"], show: false, visibility: "nobody", appIds: ["cherishly"] };
    failCommit = false;
    failNewWrite = true;
    await assertRejects(() => ownerIntimateSettings(admin, UID, openAuthor, true, hidden, true));
    assertEquals(records.get(pendingWithChanges)?.value.tags, ["submissive"]);
    assertEquals((await ownerIntimateSettings(admin, UID, openAuthor, false, null, true)).settings.tags, ["submissive"]);
    failNewWrite = false;
    const saved = await ownerIntimateSettings(admin, UID, openAuthor, true, hidden, true);
    assertEquals(saved.settings, hidden);
    assertEquals(records.size, 1);
    assert(!records.has(first) && !records.has(pendingWithChanges));
    assertEquals((await viewIntimateTags(admin, RID, openReader, [PERSON])).tagsByPerson, {});
    assertEquals(grantCalls, 2);
    await retireIntimateSettings(admin, UID, openAuthor);
    assertEquals(records.size, 0);
    assertEquals(policies.size, 0);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldJwk) Deno.env.set("ODP_CHERISHLY_APP_JWK", oldJwk);
    else Deno.env.delete("ODP_CHERISHLY_APP_JWK");
  }
});
