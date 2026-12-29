import { describe, expect, it } from "vitest";
import type { Household, Listing } from "@/protocol/types";
import { DatingSpace, LISTING_COLLECTION, PROFILE_COLLECTION, SpaceError, listingRecord, profileRecord, profileUri } from "./space";

const did = "did:plc:alice";
const spaceUri = "at:space/did:plc:authority/com.opendatingprotocol.datingSpace/demo";
const household: Household = {
  id: "hh1", kind: "single", display_name: "Alice", about: "Hello",
  people: [{ id: "p1", name: "Alice", age: 34, genders: ["Woman"], boundaries: [], interests: [], joined: true }],
  picture: "", picture_kind: "none", verified: false, last_active: "2026-11-16T00:00:00Z",
};
const listing: Listing = {
  id: "lt1", household_id: "hh1", meet: ["Man"], open_to: ["dating"], where: ["vrchat"],
  headline: "Dating", note: "Hello", boundaries: [], when: { kind: "open" }, status: "on",
  posted_via: "person", created_at: "2026-11-16T00:00:00Z", last_confirmed_at: "2026-11-16T00:00:00Z",
};

describe("Open Dating Protocol Space records", () => {
  it("says in plain words that a home takes no more requests for now", async () => {
    const client = new DatingSpace({ pdsUrl: "http://localhost", spaceUri }, async () =>
      Response.json({ error: "RateLimitExceeded", message: "Rate Limit Exceeded" }, { status: 429 }));
    await expect(client.getProfile(did)).rejects.toMatchObject({ status: 429, code: "RateLimitExceeded",
      message: "Too many requests right now. Try again in a few minutes." });
  });

  it("sends a raw image blob, then writes its reference through the private Space endpoint", async () => {
    const calls: { path: string; init: RequestInit }[] = [];
    const image = new Blob(["image"], { type: "image/webp" });
    const transport = async (path: string, init: RequestInit = {}) => {
      calls.push({ path, init });
      if (path.endsWith("com.atproto.repo.uploadBlob"))
        return Response.json({ blob: { $type: "blob", ref: { $link: "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku" }, mimeType: "image/webp", size: image.size } });
      return Response.json({ uri: "at://saved", cid: "bafyrecord" });
    };
    const client = new DatingSpace({ pdsUrl: "http://localhost", spaceUri }, transport);
    const blob = await client.uploadBlob(image);
    const record = { ...profileRecord(household), images: [{ image: blob, kind: "photo" }], picture: blob, pictureKind: "photo" };
    await client.putRawRecord(did, PROFILE_COLLECTION, record);
    expect(calls[0]?.path).toBe("/xrpc/com.atproto.repo.uploadBlob");
    expect(calls[0]?.init.body).toBe(image);
    expect(calls[0]?.init.headers).toEqual({ "content-type": "image/webp" });
    expect(calls[1]?.path).toBe("/xrpc/com.atproto.space.putRecord");
    const body = JSON.parse(String(calls[1]?.init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ space: spaceUri, repo: did, collection: PROFILE_COLLECTION, rkey: "self", validate: false });
    expect(body["record"]).toEqual(record);
  });

  it("reports a private Space write rejection without pretending the gallery saved", async () => {
    const client = new DatingSpace({ pdsUrl: "http://localhost", spaceUri }, async () =>
      Response.json({ error: "InvalidRecord", message: "Invalid image reference" }, { status: 400 }));
    await expect(client.putRawRecord(did, PROFILE_COLLECTION, profileRecord(household)))
      .rejects.toMatchObject({ status: 400, code: "InvalidRecord", message: "Invalid image reference" } satisfies Partial<SpaceError>);
  });

  it("turns an expired media permission into a plain retry instruction", async () => {
    const client = new DatingSpace({ pdsUrl: "http://localhost", spaceUri }, async () =>
      Response.json({ error: "InvalidToken", message: "Missing required scope blob:*/*" }, { status: 403 }));
    await expect(client.uploadBlob(new Blob(["image"], { type: "image/webp" })))
      .rejects.toThrow("Reload this page and try again");
  });

  it("maps Cherishly fields and keeps future fields and media", () => {
    const first = profileRecord(household);
    const memberKey = (first["people"] as Record<string, unknown>[])[0]?.["memberKey"];
    const old = {
      serviceSpecific: { value: 1 },
      videos: [{ video: { ref: { $link: "cid" } }, durationMs: 1000 }],
      images: [{ image: { ref: { $link: "photo" } }, newImageField: true }],
      people: [{ memberKey, newPersonField: "kept" }],
    };
    const result = profileRecord(household, old);
    expect(result["serviceSpecific"]).toEqual({ value: 1 });
    expect(result["videos"]).toEqual(old.videos);
    expect(result["images"]).toEqual(old.images);
    expect((result["people"] as Record<string, unknown>[])[0]?.["newPersonField"]).toBe("kept");
    expect(result["displayName"]).toBe("Alice");
    expect(listingRecord(listing, profileUri(spaceUri, did))["where"]).toEqual([{ value: "vrchat" }]);
  });

  it("does not attach a removed or reordered partner's unknown fields to someone else", () => {
    const group: Household = { ...household, kind: "group", people: [
      household.people[0]!,
      { id: "p2", name: "Bob", age: 35, genders: ["Man"], boundaries: [], interests: [], joined: false },
      { id: "p3", name: "Chris", age: 36, genders: ["Non-binary"], boundaries: [], interests: [], joined: false },
    ] };
    const first = profileRecord(group);
    const oldPeople = first["people"] as Record<string, unknown>[];
    oldPeople[1]!["futureField"] = "Bob only";
    oldPeople[2]!["futureField"] = "Chris only";
    const reordered = profileRecord({ ...group, people: [group.people[2]!, group.people[0]!, group.people[1]!] }, first);
    expect((reordered["people"] as Record<string, unknown>[]).map((p) => p["futureField"]))
      .toEqual(["Chris only", undefined, "Bob only"]);
    const removed = profileRecord({ ...group, people: [group.people[0]!, group.people[2]!] }, first);
    expect((removed["people"] as Record<string, unknown>[]).map((p) => p["futureField"]))
      .toEqual([undefined, "Chris only"]);
  });

  it("keeps partner extensions when a provisional app ID becomes a database ID", () => {
    const provisional = { id: "member-2", name: "Bob", age: 35, genders: ["Man"], boundaries: [], interests: [], joined: false };
    const first = profileRecord({ ...household, kind: "couple", people: [household.people[0]!, provisional] });
    const oldPeople = first["people"] as Record<string, unknown>[];
    const key = oldPeople[1]!["memberKey"] as string;
    oldPeople[1]!["otherClientField"] = "Bob's value";
    const confirmed = { ...provisional, id: "p_real_bob" };
    const next = profileRecord({ ...household, kind: "couple", people: [confirmed, household.people[0]!] },
      first, { p_real_bob: key });
    expect((next["people"] as Record<string, unknown>[])[0]?.["otherClientField"]).toBe("Bob's value");
    expect((next["people"] as Record<string, unknown>[])[0]?.["memberKey"]).toBe(key);
  });

  it("enforces protocol byte limits and removes cleared mapped fields", () => {
    expect(() => profileRecord({ ...household, display_name: "🙂".repeat(41) }))
      .toThrow("Profile name is too long");
    const first = profileRecord({ ...household, people: [{ ...household.people[0]!, pronouns: "she/her" }] });
    const cleared = profileRecord(household, first);
    expect((cleared["people"] as Record<string, unknown>[])[0]?.["pronouns"]).toBeUndefined();
    expect(cleared["displayName"]).toBe("Alice");
  });

  it("carries only ordinary terms and preserves a newer source during unrelated edits", () => {
    const person = { ...household.people[0]!, tags: ["hiking"], interests: ["plants"], intimate_tags: ["dominant"] };
    const profile = { ...household, people: [person] };
    const base = profileRecord(profile);
    const members = base["people"] as Record<string, unknown>[];
    expect(members[0]?.["interests"]).toEqual([{ value: "Hiking" }, { value: "plants" }]);
    expect(JSON.stringify(base)).not.toContain("dominant");
    const newerTerms = [{ value: "Chess", extension: "keep this" }];
    members[0]!["interests"] = newerTerms;
    const untouched = profileRecord({ ...profile, about: "A changed bio" }, base);
    expect((untouched["people"] as Record<string, unknown>[])[0]?.["interests"]).toEqual(newerTerms);
    expect(() => profileRecord(profile, base, {}, new Map([["p1", ["Hiking", "plants"]]])))
      .toThrow("These tags changed while you were editing");
    const edited = profileRecord(profile, base, {}, new Map([["p1", ["chess"]]]));
    expect((edited["people"] as Record<string, unknown>[])[0]?.["interests"]).toEqual([{ value: "Hiking" }, { value: "plants" }]);
  });

  it("reads, writes and deletes the owner's two Space records", async () => {
    const records = new Map<string, Record<string, unknown>>();
    const seen: string[] = [];
    const writtenRkeys: string[] = [];
    let listingRkey = "";
    const transport = async (path: string, init: RequestInit = {}) => {
      const url = new URL(path, "http://localhost");
      const name = url.pathname.split(".").at(-1);
      seen.push(name ?? "");
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      const collection = (url.searchParams.get("collection") ?? body["collection"]) as string;
      if (name === "getRecord") {
        const value = records.get(collection);
        return new Response(JSON.stringify(value ? { value } : { error: "RecordNotFound" }), { status: value ? 200 : 404 });
      }
      if (name === "listRecords") {
        const value = records.get(collection);
        return new Response(JSON.stringify({ records: value ? [{ collection, rkey: collection === LISTING_COLLECTION ? listingRkey : "self", value }] : [] }), { status: 200 });
      }
      if (name === "putRecord") {
        records.set(collection, body["record"] as Record<string, unknown>);
        if (collection === LISTING_COLLECTION) { listingRkey = String(body["rkey"]); writtenRkeys.push(listingRkey); }
      }
      if (name === "deleteRecord") records.delete(collection);
      return new Response("{}", { status: 200 });
    };
    const client = new DatingSpace({ pdsUrl: "http://localhost", spaceUri }, transport);
    await client.saveProfile(did, household);
    await client.saveListing(did, listing);
    expect(writtenRkeys[0]).toMatch(/^[234567abcdefghijklmnopqrstuvwxyz]{13}$/);
    expect((await client.getProfile(did))?.["displayName"]).toBe("Alice");
    expect((await client.getListing(did))?.["profile"]).toBe(profileUri(spaceUri, did));
    await client.deleteProfile(did);
    expect(await client.getProfile(did)).toBeNull();
    expect(await client.getListing(did)).toBeNull();
    expect(seen.filter((x) => x === "deleteRecord")).toHaveLength(2);
    expect(records.has(PROFILE_COLLECTION) || records.has(LISTING_COLLECTION)).toBe(false);
  });

  it("does not overwrite or delete another client's listing", async () => {
    const otherRkey = "2222222222222";
    const other = { $type: LISTING_COLLECTION, profile: profileUri(spaceUri, did),
      createdBy: "https://other.example.com", status: "on", headline: "Other client" };
    const listings = new Map<string, Record<string, unknown>>([[otherRkey, other]]);
    let ownProfile: Record<string, unknown> | null = null;
    const client = new DatingSpace({ pdsUrl: "http://localhost", spaceUri }, async (path, init = {}) => {
      const url = new URL(path, "http://localhost");
      const method = url.pathname.split(".").at(-1);
      const body = init.body ? JSON.parse(String(init.body)) as { collection: string; rkey: string; record?: Record<string, unknown> } : null;
      const collection = url.searchParams.get("collection") ?? body?.collection;
      const rkey = url.searchParams.get("rkey") ?? body?.rkey;
      if (method === "listRecords") return Response.json({ records: [...listings].map(([key, value]) => ({ rkey: key, value })) });
      if (method === "getRecord") {
        const value = collection === PROFILE_COLLECTION ? ownProfile : listings.get(rkey ?? "");
        return value ? Response.json({ value }) : Response.json({ error: "RecordNotFound" }, { status: 404 });
      }
      if (method === "putRecord") {
        if (collection === PROFILE_COLLECTION) ownProfile = body?.record ?? null;
        else listings.set(rkey!, body!.record!);
      }
      if (method === "deleteRecord") {
        if (collection === PROFILE_COLLECTION) ownProfile = null;
        else listings.delete(rkey!);
      }
      if (method === "clearRecords") { ownProfile = null; listings.clear(); }
      return Response.json({});
    });
    await client.saveProfile(did, household);
    await client.saveListing(did, listing);
    expect(listings.size).toBe(2);
    expect(listings.get(otherRkey)).toEqual(other);
    await client.deleteProfile(did);
    expect(listings.size).toBe(1);
    expect(listings.get(otherRkey)).toEqual(other);
    await client.clearAllRecords(did);
    expect(listings.size).toBe(0);
  });
});
