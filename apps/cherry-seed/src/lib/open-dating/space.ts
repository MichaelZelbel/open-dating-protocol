import type { Household, Light, Person } from "@/protocol/types";
import { portableInterests } from "@/protocol/tags";
import { sha256 } from "@noble/hashes/sha256";
import { validateDatingRecord, validateListingTarget } from "./schema";

export const SPACE_TYPE = "com.opendatingprotocol.datingSpace";
export const PROFILE_COLLECTION = "com.opendatingprotocol.profile";
export const LISTING_COLLECTION = "com.opendatingprotocol.listing";
export const CHERISHLY_CLIENT_URI = "https://cherishly.love";
const TID_ALPHABET = "234567abcdefghijklmnopqrstuvwxyz";
let lastTid = 0n;

function newTid(): string {
  const random = new Uint16Array(1);
  crypto.getRandomValues(random);
  const candidate = (BigInt(Date.now()) * 1000n << 10n) | BigInt((random[0] ?? 0) & 1023);
  let value = candidate > lastTid ? candidate : lastTid + 1n;
  lastTid = value;
  let result = "";
  for (let i = 0; i < 13; i++) {
    result = TID_ALPHABET[Number(value & 31n)] + result;
    value >>= 5n;
  }
  return result;
}

export type RecordValue = Record<string, unknown>;
export type SpaceTransport = (path: string, init?: RequestInit) => Promise<Response>;
export type SpaceConfig = { spaceUri: string; pdsUrl: string };

export class SpaceError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

function assertSpace(uri: string): void {
  if (!/^at:\/\/did:[^/]+\/space\/com\.opendatingprotocol\.datingSpace\/[^/]+$/.test(uri))
    throw new Error("Invalid Open Dating Protocol Space URI");
}

function assertDid(did: string): void {
  if (!/^did:[a-z0-9]+:[^/]+$/.test(did)) throw new Error("Invalid AT account DID");
}

function term(value: string, normalized: boolean): { value: string } {
  return { value: limited(normalized ? value.replaceAll("_", "-") : value, 120, "Profile term") };
}

function limited(value: string, bytes: number, field: string): string {
  if (new TextEncoder().encode(value).length > bytes)
    throw new Error(`${field} is too long. Please shorten it and try again.`);
  return value;
}

function terms(values: string[], normalized = false, previous: unknown = []): RecordValue[] {
  const old = Array.isArray(previous) ? previous as RecordValue[] : [];
  return values.map((value) => {
    const next = term(value, normalized);
    const preserved = old.find((item) => item?.["value"] === next.value);
    return { ...(preserved ?? {}), ...next };
  });
}

export function stableMemberKey(personId: string): string {
  return "c-" + Array.from(sha256(new TextEncoder().encode(personId)).slice(0, 16))
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class ProfileInterestsChanged extends Error {
  constructor() {
    super("These tags changed while you were editing. Reopen your profile to see the latest choices, then try again.");
  }
}

type InterestEdits = ReadonlyMap<string, readonly string[]>;
const interestWord = (value: string) => value.trim().toLowerCase();
const normalizeInterests = (values: readonly string[]) =>
  JSON.stringify([...new Set(values.map(interestWord).filter(Boolean))].sort());

function preservePerson(old: unknown, current: Person, memberKey: string, previousInterests?: readonly string[]): RecordValue {
  const source = old && typeof old === "object" && !Array.isArray(old) ? old as RecordValue : {};
  const currentInterests = portableInterests({ tags: current.tags ?? [], interests: current.interests });
  let interests: RecordValue[] | undefined;
  if (!old) interests = terms(currentInterests);
  else if (previousInterests !== undefined) {
    const oldTerms = Array.isArray(source["interests"]) ? source["interests"].filter(
      (term): term is RecordValue & { value: string } => term && typeof term === "object" && typeof term.value === "string",
    ) : [];
    const observed = oldTerms.map(({ value }) => value);
    if (normalizeInterests(observed) !== normalizeInterests(currentInterests)) {
      if (normalizeInterests(observed) !== normalizeInterests(previousInterests)) throw new ProfileInterestsChanged();
      interests = currentInterests.map((value) => ({
        ...oldTerms.find((item) => interestWord(item.value) === interestWord(value)),
        ...term(value, false),
      }));
    }
  }
  const record: RecordValue = {
    ...source,
    memberKey,
    name: limited(current.name, 80, "Name"),
    ...(current.age >= 18 ? { age: current.age } : {}),
    genders: terms(current.genders, false, source["genders"]),
    ...(current.pronouns ? { pronouns: limited(current.pronouns, 80, "Pronouns") } : {}),
    ...(current.orientation ? { orientation: limited(current.orientation, 120, "Orientation") } : {}),
    boundaries: terms(current.boundaries, false, source["boundaries"]),
    ...(interests !== undefined ? { interests } : {}),
  };
  if (!current.pronouns) delete record["pronouns"];
  if (!current.orientation) delete record["orientation"];
  return record;
}

/** Only mapped fields change. Unknown top-level, person, image and video fields survive edits. */
export function profileRecord(h: Household, previous: RecordValue = {}, memberKeys: Record<string, string> = {},
  interestEdits?: InterestEdits): RecordValue {
  const oldPeople = Array.isArray(previous["people"]) ? previous["people"] as RecordValue[] : [];
  const byKey = new Map(oldPeople.filter((p) => typeof p["memberKey"] === "string")
    .map((p) => [p["memberKey"], p]));
  const record: RecordValue = {
    ...previous,
    $type: PROFILE_COLLECTION,
    kind: h.kind,
    displayName: limited(h.display_name, 160, "Profile name"),
    about: limited(h.about, 2000, "About"),
    ...(h.home_base ? { homeBase: limited(h.home_base, 160, "Home base") } : {}),
    people: h.people.map((p) => {
      const key = memberKeys[p.id] ?? stableMemberKey(p.id);
      return preservePerson(byKey.get(key), p, key, interestEdits?.get(p.id));
    }),
  };
  if (!h.home_base) delete record["homeBase"];
  return record;
}

export function listingRecord(l: Light, profileUri: string, previous: RecordValue = {}): RecordValue {
  const record: RecordValue = {
    ...previous,
    $type: LISTING_COLLECTION,
    profile: profileUri,
    createdBy: CHERISHLY_CLIENT_URI,
    headline: limited(l.headline, 160, "Headline"),
    note: limited(l.note, 800, "Note"),
    meet: terms(l.meet, false, previous["meet"]),
    coupleMix: terms(l.couple_mix ?? [], true, previous["coupleMix"]),
    openTo: terms(l.open_to, true, previous["openTo"]),
    where: terms(l.where, true, previous["where"]),
    ...(l.city ? { city: limited(l.city, 160, "City") } : {}),
    ...(l.radius_km ? { radiusKm: l.radius_km } : {}),
    ...(l.other_vr ? { otherVr: limited(l.other_vr, 160, "VR platform") } : {}),
    ...(l.game ? { game: limited(l.game, 160, "Game") } : {}),
    boundaries: terms(l.boundaries, false, previous["boundaries"]),
    timing: l.when,
    status: l.status,
    createdAt: l.created_at,
  };
  if (!l.city) delete record["city"];
  if (!l.radius_km) delete record["radiusKm"];
  if (!l.other_vr) delete record["otherVr"];
  if (!l.game) delete record["game"];
  return record;
}

export function profileUri(spaceUri: string, did: string): string {
  assertSpace(spaceUri);
  assertDid(did);
  return `${spaceUri}/${did}/${PROFILE_COLLECTION}/self`;
}

export function listingUri(spaceUri: string, did: string, rkey: string): string {
  assertSpace(spaceUri);
  assertDid(did);
  if (!/^[234567abcdefghijklmnopqrstuvwxyz]{13}$/.test(rkey)) throw new Error("Invalid listing TID");
  return `${spaceUri}/${did}/${LISTING_COLLECTION}/${rkey}`;
}

export class DatingSpace {
  constructor(public config: SpaceConfig, private request: SpaceTransport) {
    assertSpace(config.spaceUri);
  }

  private async call<T>(method: "GET" | "POST", nsid: string, params?: Record<string, unknown>, body?: BodyInit, mime = "application/json"): Promise<T> {
    const query = params ? `?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))}` : "";
    const response = await this.request(`/xrpc/${nsid}${query}`, {
      method,
      ...(body ? { body } : {}),
      ...(body ? { headers: { "content-type": mime } } : {}),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({})) as { error?: string; message?: string };
      throw new SpaceError(response.status, error.error ?? "RequestFailed", error.message ?? `Space request failed (${response.status})`);
    }
    return await response.json() as T;
  }

  private args(did: string, collection: string, rkey = "self") {
    assertDid(did);
    return { space: this.config.spaceUri, repo: did, collection, rkey };
  }

  async getRecord(did: string, collection: string, rkey = "self"): Promise<RecordValue | null> {
    try {
      const result = await this.call<{ value: RecordValue }>("GET", "com.atproto.space.getRecord", this.args(did, collection, rkey));
      validateDatingRecord(collection, result.value);
      if (collection === LISTING_COLLECTION) validateListingTarget(result.value, profileUri(this.config.spaceUri, did));
      return result.value;
    } catch (error) {
      if (error instanceof SpaceError && (error.status === 404 || error.code === "RecordNotFound" || error.code === "RepoNotFound")) return null;
      throw error;
    }
  }

  getProfile(did: string) { return this.getRecord(did, PROFILE_COLLECTION); }

  async listRecords(did: string, collection: string): Promise<{ rkey: string; value: RecordValue }[]> {
    assertDid(did);
    const records: { rkey: string; value: RecordValue }[] = [];
    let cursor: string | undefined;
    do {
      let page: { records: { rkey: string; value: RecordValue }[]; cursor?: string };
      try {
        page = await this.call("GET", "com.atproto.space.listRecords", { space: this.config.spaceUri, repo: did, collection, limit: 100, ...(cursor ? { cursor } : {}) });
      } catch (error) {
        if (error instanceof SpaceError && error.code === "RepoNotFound") return [];
        throw error;
      }
      for (const record of page.records) {
        validateDatingRecord(collection, record.value);
        if (collection === LISTING_COLLECTION) validateListingTarget(record.value, profileUri(this.config.spaceUri, did));
      }
      records.push(...page.records);
      if (records.length > 1000) throw new Error("Too many Space records to inspect safely");
      cursor = page.cursor;
    } while (cursor);
    return records;
  }

  async getListingEntry(did: string): Promise<{ rkey: string; value: RecordValue } | null> {
    const records = await this.listRecords(did, LISTING_COLLECTION);
    return records.find((item) => item.value["createdBy"] === CHERISHLY_CLIENT_URI &&
      item.value["profile"] === profileUri(this.config.spaceUri, did) &&
      /^[234567abcdefghijklmnopqrstuvwxyz]{13}$/.test(item.rkey)) ?? null;
  }

  async getListing(did: string) { return (await this.getListingEntry(did))?.value ?? null; }

  private async put(did: string, collection: string, record: RecordValue, rkey = "self"): Promise<void> {
    validateDatingRecord(collection, record);
    if (collection === LISTING_COLLECTION) validateListingTarget(record, profileUri(this.config.spaceUri, did));
    await this.call("POST", "com.atproto.space.putRecord", undefined, JSON.stringify({
      // Standard custom-record path: independent PDS hosts need not compile ODP Lexicons.
      ...this.args(did, collection, rkey), record, validate: false,
    }));
  }

  async putRawRecord(did: string, collection: string, record: RecordValue, rkey = "self"): Promise<void> {
    if (collection !== PROFILE_COLLECTION && collection !== LISTING_COLLECTION)
      throw new Error("Unsupported Open Dating Protocol collection");
    await this.put(did, collection, record, rkey);
  }

  async saveProfile(did: string, household: Household, memberKeys: Record<string, string> = {},
    interestEdits?: InterestEdits): Promise<RecordValue> {
    const record = profileRecord(household, await this.getProfile(did) ?? {}, memberKeys, interestEdits);
    await this.put(did, PROFILE_COLLECTION, record);
    return await this.getProfile(did) ?? record;
  }

  async saveListing(did: string, light: Light): Promise<RecordValue> {
    const existing = await this.getListingEntry(did);
    const record = listingRecord(light, profileUri(this.config.spaceUri, did), existing?.value ?? {});
    const rkey = existing?.rkey && /^[234567abcdefghijklmnopqrstuvwxyz]{13}$/.test(existing.rkey) ? existing.rkey : newTid();
    await this.put(did, LISTING_COLLECTION, record, rkey);
    return await this.getRecord(did, LISTING_COLLECTION, rkey) ?? record;
  }

  async deleteProfile(did: string): Promise<void> {
    for (const item of await this.listRecords(did, LISTING_COLLECTION)) {
      if (item.value["createdBy"] === CHERISHLY_CLIENT_URI &&
          item.value["profile"] === profileUri(this.config.spaceUri, did))
        await this.deleteRecord(did, LISTING_COLLECTION, item.rkey);
    }
    await this.deleteRecord(did, PROFILE_COLLECTION);
  }

  async deleteListing(did: string, rkey: string): Promise<void> {
    const listing = await this.getRecord(did, LISTING_COLLECTION, rkey);
    if (!listing) return;
    if (listing["createdBy"] !== CHERISHLY_CLIENT_URI ||
        listing["profile"] !== profileUri(this.config.spaceUri, did))
      throw new Error("Cannot remove another client's listing");
    await this.deleteRecord(did, LISTING_COLLECTION, rkey);
  }

  /** Explicit Space exit only: removes this account's records from every client. */
  async clearAllRecords(did: string): Promise<void> {
    assertDid(did);
    await this.call("POST", "com.atproto.space.clearRecords", undefined,
      JSON.stringify({ space: this.config.spaceUri, repo: did }));
    const [profiles, listings] = await Promise.all([
      this.listRecords(did, PROFILE_COLLECTION), this.listRecords(did, LISTING_COLLECTION),
    ]);
    if (profiles.length || listings.length) throw new Error("The AT host still has dating Space records. Please retry.");
  }

  private async deleteRecord(did: string, collection: string, rkey = "self"): Promise<void> {
    if (!await this.getRecord(did, collection, rkey)) return;
    await this.call("POST", "com.atproto.space.deleteRecord", undefined,
      JSON.stringify(this.args(did, collection, rkey)));
  }

  async uploadBlob(blob: Blob): Promise<RecordValue> {
    try {
      const result = await this.call<{ blob: RecordValue }>("POST", "com.atproto.repo.uploadBlob", undefined, blob, blob.type);
      return result.blob;
    } catch (error) {
      if (error instanceof SpaceError && /Missing required scope.*blob:/i.test(error.message))
        throw new Error("Your gallery sign-in needs a refresh. Reload this page and try again.");
      throw error;
    }
  }

  async getBlob(did: string, cid: string): Promise<Blob> {
    assertDid(did);
    const query = new URLSearchParams({ space: this.config.spaceUri, repo: did, cid });
    const response = await this.request(`/xrpc/com.atproto.space.getBlob?${query}`);
    if (!response.ok) throw new SpaceError(response.status, "BlobUnavailable", "Profile media is unavailable");
    return await response.blob();
  }
}
