import { appName } from "@/config/settings";
import type { FinishInput, Me } from "@/lib/cherishly/api";
import { householdOfPerson, profileOf } from "@/protocol/ops";
import type { Household, Listing, Person, State } from "@/protocol/types";
import { portableInterests, splitPortableInterests, validatePublicTags } from "@/protocol/tags";
import { LAB_ENABLED, requireOwnerSpace, restoreSpace, type SpaceConnection } from "./auth";
import { db } from "@/lib/cherishly/client";
import { squarePicture } from "@/lib/cherishly/picture";
import { profileRecord, stableMemberKey, type RecordValue } from "./space";
import { removeOurListing } from "./account-space";
import { AccountRefused, accountShut } from "./own-account";
import { plainText } from "@/lib/plain";

const word = (value: unknown, fallback = "") => typeof value === "string" ? value : fallback;
const number = (value: unknown, fallback = 0) => typeof value === "number" && Number.isFinite(value) ? value : fallback;
const fromTerms = (value: unknown, normalized = false) => Array.isArray(value)
  ? value.filter((t): t is { value: string } => Boolean(t) && typeof t === "object" && typeof t.value === "string")
    .map((t) => normalized ? t.value.replaceAll("-", "_") : t.value)
  : [];

export function assertLinkedDid(linkedDid: string | null, connectedDid: string): void {
  if (linkedDid && linkedDid !== connectedDid)
    throw new Error("This profile is linked to another identity. Open profile settings to check it before making changes.");
}

async function ownLinkedDid(householdId?: string): Promise<string | null> {
  const { data, error } = await db().rpc("browse_view");
  if (error || !data?.me) throw new Error(`Could not verify your ${appName()} account's AT link`);
  const me = data.me as Me;
  const target = householdId ?? me.household_id;
  if (householdId && householdId !== me.household_id)
    throw new Error(`That profile is not in your ${appName()} account`);
  const { data: link, error: linkError } = await db().rpc("my_odp_link");
  if (linkError) throw new Error("Could not verify your linked AT account");
  if (link && link.household_id !== target) throw new Error("AT link belongs to another profile");
  return typeof link?.did === "string" ? link.did : null;
}

export async function assertPortableOwner(connectedDid: string, householdId?: string): Promise<void> {
  if (LAB_ENABLED) return;
  const linkedDid = await ownLinkedDid(householdId);
  assertLinkedDid(linkedDid, connectedDid);
  if (!linkedDid) throw new Error("Your gallery is not ready to edit yet.");
}

async function ownMemberKeys(): Promise<Record<string, string>> {
  if (LAB_ENABLED) return {};
  const { data, error } = await db().rpc("my_odp_member_keys");
  if (error || !data || typeof data !== "object" || Array.isArray(data))
    throw new Error("Could not read portable member identities");
  return data as Record<string, string>;
}

export function validTiming(value: unknown): value is Listing["when"] {
  if (!value || typeof value !== "object") return false;
  const timing = value as RecordValue;
  if (timing["kind"] === "open") return true;
  if (timing["kind"] === "now") return typeof timing["until"] === "string" && Number.isFinite(Date.parse(timing["until"]));
  if (timing["kind"] === "window") return typeof timing["from"] === "string" && typeof timing["to"] === "string" &&
    Number.isFinite(Date.parse(timing["from"])) && Number.isFinite(Date.parse(timing["to"])) &&
    Date.parse(timing["from"]) < Date.parse(timing["to"]);
  return false;
}

export function householdForWrite(input: FinishInput, me: Me, state: State): Household {
  const old = householdOfPerson(state, me.person_id);
  const change = input.household;
  const self = old?.people.find((p) => p.id === me.person_id);
  const publicTags = (current: Person | undefined, patch: PublicTags | undefined): Partial<Pick<Person, "tags" | "interests">> => {
    if (patch?.tags === undefined && patch?.interests === undefined) return {};
    const tags = patch.tags ?? current?.tags ?? [];
    const interests = patch.interests ?? current?.interests ?? [];
    if (JSON.stringify(tags) !== JSON.stringify(current?.tags ?? []) ||
        JSON.stringify(interests) !== JSON.stringify(current?.interests ?? []))
      validatePublicTags({ tags, interests }, current?.interests);
    return { tags, interests };
  };
  const people: Person[] = change ? [
    {
      ...(self ?? { id: me.person_id, name: me.name, age: me.age, joined: true, boundaries: [], interests: [] }),
      name: me.name, age: me.age,
      genders: change.me.genders ?? self?.genders ?? [],
      ...publicTags(self, change.me),
    },
    ...change.partners.map((p, index) => {
      const existing = old?.people.find((person) => person.id === p.id);
      return {
        ...(existing ?? { id: p.id ?? `member-${index + 2}`, joined: false, boundaries: [], interests: [] }),
        name: p.name,
        age: p.age ?? existing?.age ?? 0,
        genders: p.genders ?? existing?.genders ?? [],
        ...publicTags(existing, existing?.joined ? undefined : p),
      };
    }),
  ] : (old?.people ?? []).map((person) => person.id === me.person_id
    ? { ...person, ...publicTags(person, input.self_tags) } : person);
  if (!people.length) throw new Error(`Create a ${appName()} account before writing a Space profile`);
  const homeBase = change?.home_base ?? old?.home_base;
  return {
    id: old?.id ?? "space-self", kind: change?.kind ?? old?.kind ?? "single",
    display_name: people.map((p) => p.name).join(" & "), people,
    about: change?.about ?? old?.about ?? "",
    ...(homeBase ? { home_base: homeBase } : {}),
    picture: old?.picture ?? "", picture_kind: old?.picture_kind ?? "none",
    verified: old?.verified ?? false, last_active: new Date().toISOString(),
  };
}

/**
 * What the database leaves of a profile whose original was gone (`inactivate_odp_profile`). A member can
 * write the same headline, but never a profile that is open to nothing: `finish_wizard` refuses it.
 */
const isEmptied = (l: Listing): boolean => l.headline === "Removed profile" && !l.open_to?.length;

type PublicTags = { tags?: string[] | undefined; interests?: string[] | undefined };

export function listingForWrite(input: FinishInput, h: Household, state: State): Listing {
  const old = input.edit_listing_id ? state.listings.find((l) => l.id === input.edit_listing_id) : profileOf(state, h.id);
  return {
    id: old?.id ?? "space-self", household_id: h.id,
    meet: input.listing.meet, ...(input.listing.couple_mix ? { couple_mix: input.listing.couple_mix } : {}),
    open_to: input.listing.open_to, where: input.listing.where,
    ...(input.listing.city ? { city: input.listing.city } : {}),
    ...(input.listing.radius_km ? { radius_km: input.listing.radius_km } : {}),
    ...(input.listing.other_vr ? { other_vr: input.listing.other_vr } : {}),
    ...(input.listing.game ? { game: input.listing.game } : {}),
    headline: input.listing.headline, note: input.listing.note ?? "",
    boundaries: input.listing.boundaries ?? [], when: input.listing.when ?? { kind: "open" },
    // An edit never shows a hidden profile: only "Show in Browse again" does. A new one starts visible,
    // and so does one whose original was gone and is written again.
    status: old && !isEmptied(old) ? old.status : "on",
    posted_via: "person",
    created_at: old?.created_at ?? new Date().toISOString(),
    last_confirmed_at: new Date().toISOString(),
  };
}

export async function savePortableProfile(input: FinishInput, me: Me, state: State): Promise<void> {
  const connection = await restoreSpace();
  if (!connection) throw new Error(accountShut("Your profile could not be prepared right now."));
  requireOwnerSpace(connection);
  const household = householdForWrite(input, me, state);
  assertLinkedDid(await ownLinkedDid(me.household_id ?? undefined), connection.did);
  const before = householdOfPerson(state, me.person_id);
  const edits = new Map<string, readonly string[]>();
  const remember = (id: string, requested: PublicTags | undefined) => {
    if (requested?.tags === undefined && requested?.interests === undefined) return;
    const original = input.tag_baseline?.[id] ?? before?.people.find((person) => person.id === id);
    edits.set(id, original ? portableInterests(original) : []);
  };
  remember(me.person_id, input.household?.me ?? input.self_tags);
  for (const partner of input.household?.partners ?? []) {
    if (partner.id && !before?.people.find((person) => person.id === partner.id)?.joined)
      remember(partner.id, partner);
  }
  await connection.space.saveProfile(connection.did, household, await ownMemberKeys(), edits);
  await connection.space.saveListing(connection.did, listingForWrite(input, household, state));
}

export async function bindPortableProfile(ownerMemberKey?: string): Promise<void> {
  if (LAB_ENABLED) return;
  const connection = await restoreSpace();
  if (!connection) throw new Error(accountShut("Your profile could not be prepared right now."));
  requireOwnerSpace(connection);
  let selectedKey = ownerMemberKey;
  if (!selectedKey) {
    const { data, error } = await db().rpc("browse_view");
    if (error || !data?.me?.person_id) throw new Error(`Could not identify your ${appName()} profile member`);
    const personId = data.me.person_id as string;
    selectedKey = (await ownMemberKeys())[personId] ?? stableMemberKey(personId);
  }
  const body = connection.ownerSpace
    ? { operation: "bindOwner", ownerMemberKey: selectedKey,
      ...(!connection.managed && !connection.own ? { delegationToken: await connection.delegationToken() } : {}) }
    : { delegationToken: await connection.delegationToken(), ownerMemberKey: selectedKey };
  const { data, error } = await db().functions.invoke("odp-bind", { body });
  if (error?.context instanceof Response) {
    const reply = await error.context.clone().json().catch(() => null) as { code?: unknown; error?: unknown } | null;
    if ((reply?.code === "other_person" || reply?.code === "other_account") && typeof reply.error === "string")
      throw new AccountRefused(plainText(reply.error));
  }
  if (error || !data?.ok) throw new Error(`Your profile was saved, but ${appName()} could not finish setting it up. Try again.`);
}

export async function refreshPortableProjection(connection: SpaceConnection): Promise<{ active: boolean }> {
  if (LAB_ENABLED) return { active: true };
  const body = connection.ownerSpace
    ? { operation: "refreshOwner" }
    : { operation: "refreshOwn", delegationToken: await connection.delegationToken() };
  const { data, error } = await db().functions.invoke("odp-bind", { body });
  if (error || !data?.ok || typeof data.active !== "boolean")
    throw new Error(`Your change was saved. ${appName()} could not refresh Browse yet.`);
  return { active: data.active };
}

/**
 * Hidden or shown again: Browse follows at once. The change itself is saved by then, so a server that is
 * busy is asked once more and otherwise only costs time (the scheduled refresh comes within half an hour).
 */
async function followInBrowse(connection: SpaceConnection): Promise<void> {
  for (const wait of [1500, 0]) {
    try { await refreshPortableProjection(connection); return; }
    catch (error) {
      if (!wait) console.warn("Browse follows with the next refresh", error);
      else await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

/** Moves an existing Cherishly profile into the member's AT account without changing local IDs. */
export async function migrateExistingProfile(connection: NonNullable<Awaited<ReturnType<typeof restoreSpace>>>): Promise<string | null> {
  requireOwnerSpace(connection);
  if (await connection.space.getProfile(connection.did)) return null;
  const { data, error } = await db().rpc("browse_view");
  if (error || !data?.me || !data?.state) throw new Error(`Could not read your existing ${appName()} profile`);
  const me = data.me as Me;
  const state = data.state as State;
  const household = householdOfPerson(state, me.person_id);
  const listing = household && profileOf(state, household.id);
  if (!household || !listing || isEmptied(listing)) return null;
  assertLinkedDid(await ownLinkedDid(household.id), connection.did);
  const record = profileRecord(household, {}, await ownMemberKeys());
  let movedImageCid: string | null = null;
  let movedImageSize = 0;
  if (household.picture) {
    const response = await fetch(household.picture, { redirect: "error" });
    if (!response.ok) throw new Error("Your existing picture could not be moved to your AT account");
    const blob = await response.blob();
    if (!blob.type.startsWith("image/"))
      throw new Error("Your existing picture needs a supported image format before migration");
    let prepared: Blob;
    try { prepared = await squarePicture(new File([blob], "profile-picture", { type: blob.type })); }
    catch { throw new Error(`Your existing picture could not be prepared for the AT profile. The ${appName()} copy is still safe.`); }
    const image = await connection.space.uploadBlob(prepared);
    movedImageCid = (image["ref"] as { $link?: string } | undefined)?.$link ?? null;
    movedImageSize = prepared.size;
    const kind = household.picture_kind === "game_character" ? "game-character" :
      household.picture_kind === "avatar" ? "avatar" : "photo";
    record["images"] = [{ image, kind, alt: "Profile picture" }];
    record["picture"] = image;
    record["pictureKind"] = kind;
  }
  await connection.space.putRawRecord(connection.did, "com.opendatingprotocol.profile", record);
  await connection.space.saveListing(connection.did, listing);
  const readback = await connection.space.getProfile(connection.did);
  if (!readback || readback["displayName"] !== record["displayName"])
    throw new Error("Your AT profile did not read back after migration");
  if (movedImageCid && (await connection.space.getBlob(connection.did, movedImageCid)).size !== movedImageSize)
    throw new Error("Your picture did not read back from your AT account");
  return household.picture ? household.id : null;
}

/** A profile brought from another client keeps its source fields; Cherishly adds only its listing. */
export async function ensureCherishlyListing(connection: NonNullable<Awaited<ReturnType<typeof restoreSpace>>>): Promise<void> {
  requireOwnerSpace(connection);
  if (await connection.space.getListing(connection.did)) return;
  const { data, error } = await db().rpc("browse_view");
  if (error || !data?.me || !data?.state) throw new Error(`Could not read your ${appName()} account`);
  const me = data.me as Me;
  const state = data.state as State;
  const household = householdOfPerson(state, me.person_id);
  const listing = household && profileOf(state, household.id);
  if (!household || !listing)
    throw new Error(`Create a ${appName()} profile before linking this existing AT profile`);
  assertLinkedDid(await ownLinkedDid(household.id), connection.did);
  await connection.space.saveListing(connection.did, listing);
}

export async function removeMovedLegacyPicture(householdId: string): Promise<void> {
  const { error } = await db().storage.from("pictures").remove([`${householdId}/picture.webp`]);
  if (error) throw new Error(`Your AT profile is linked, but ${appName()} could not remove its old picture copy`);
}

async function removeProfileRecords(connection: SpaceConnection): Promise<void> {
  if (!LAB_ENABLED && connection.managed && connection.ownerSpace) {
    const { data, error } = await db().functions.invoke("odp-managed", { body: { operation: "retire-sharing" } });
    if (error || !data?.ok) throw new Error(`${appName()} could not withdraw your profile from connected apps. Try removing your profile again.`);
    return;
  }
  await connection.space.deleteProfile(connection.did);
}

export async function deletePortableProfile(expectedHouseholdId?: string): Promise<void> {
  const connection = await restoreSpace();
  if (!connection) throw new Error(accountShut("Your profile is unavailable right now. Try again."));
  const linkedDid = await ownLinkedDid(expectedHouseholdId);
  assertLinkedDid(linkedDid, connection.did);
  if (expectedHouseholdId && !linkedDid) throw new Error(`No AT profile is linked to this ${appName()} account`);
  await removeProfileRecords(connection);
}

export async function syncPortableFromState(me: Me, state: State): Promise<void> {
  const connection = await restoreSpace();
  if (!connection) throw new Error(accountShut("Your profile is unavailable right now. Try again."));
  const household = householdOfPerson(state, me.person_id);
  assertLinkedDid(await ownLinkedDid(household?.id), connection.did);
  const listing = household && profileOf(state, household.id);
  if (!household || !listing) {
    // In an account of their own the profile is not this app's to delete: only its listing goes.
    if (connection.own && connection.ownerSpace) await removeOurListing(connection);
    else await removeProfileRecords(connection);
    return;
  }
  if (!connection.ownerSpace && !LAB_ENABLED && listing.status === "off") {
    // A legacy profile can be taken off Browse while its owner keeps the original records.
    const entry = await connection.space.getListingEntry(connection.did);
    if (entry) await connection.space.putRawRecord(connection.did, "com.opendatingprotocol.listing", { ...entry.value, status: "off" }, entry.rkey);
    return;
  }
  requireOwnerSpace(connection);
  if (isEmptied(listing)) {
    // The account keeps the original, and only whether it is shown may change in it.
    const entry = await connection.space.getListingEntry(connection.did);
    if (!entry || !(await connection.space.getProfile(connection.did)))
      throw new Error("Your profile is empty. Fill it in under My profile and save it.");
    await connection.space.putRawRecord(connection.did, "com.opendatingprotocol.listing", { ...entry.value, status: listing.status }, entry.rkey);
  } else {
    await connection.space.saveProfile(connection.did, household, await ownMemberKeys());
    await connection.space.saveListing(connection.did, listing);
  }
  await followInBrowse(connection);
}

export function overlayOwnSpaceProfile(state: State, me: Me, profile: RecordValue | null, listing: RecordValue | null,
  memberKeys: Record<string, string> = {}): State {
  const old = householdOfPerson(state, me.person_id);
  if (!old) return state;
  const existing = profileOf(state, old.id);
  if (!profile || !listing || listing["status"] !== "on" || !validTiming(listing["timing"]))
    return { ...state, listings: state.listings.filter((l) => l.household_id !== old.id || l.retired) };
  const people = Array.isArray(profile["people"]) ? profile["people"] as RecordValue[] : [];
  const oldByKey = new Map(old.people.map((person) => [memberKeys[person.id] ?? stableMemberKey(person.id), person]));
  const h: Household = {
    ...old,
    kind: profile["kind"] === "couple" || profile["kind"] === "group" ? profile["kind"] : "single",
    display_name: word(profile["displayName"], old.display_name),
    about: word(profile["about"]),
    home_base: word(profile["homeBase"]),
    picture: "",
    picture_kind: "none",
    verified: old.example ? false : old.verified,
    people: people.map((p, i) => ({
      ...(oldByKey.get(word(p["memberKey"])) ?? (people.length === 1 && old.people.length === 1 ? old.people[0] : undefined)
        ?? { id: `space-member-${word(p["memberKey"], String(i))}`, joined: false, verified: false }),
      name: word(p["name"]), age: number(p["age"]), genders: fromTerms(p["genders"]),
      pronouns: word(p["pronouns"]), orientation: word(p["orientation"]),
      boundaries: fromTerms(p["boundaries"]), ...splitPortableInterests(fromTerms(p["interests"])),
      ...(old.example ? { verified: false } : {}),
    })),
  };
  const l: Listing = {
    ...(existing ?? {
      id: `space-${me.person_id}`, household_id: old.id, posted_via: "person",
      created_at: word(listing["createdAt"], new Date().toISOString()), last_confirmed_at: new Date().toISOString(),
    }),
    meet: fromTerms(listing["meet"]),
    ...(Array.isArray(listing["coupleMix"]) ? { couple_mix: fromTerms(listing["coupleMix"], true) as NonNullable<Listing["couple_mix"]> } : {}),
    open_to: fromTerms(listing["openTo"], true) as Listing["open_to"],
    where: fromTerms(listing["where"], true) as Listing["where"],
    city: word(listing["city"]), radius_km: number(listing["radiusKm"]),
    other_vr: word(listing["otherVr"]), game: word(listing["game"]),
    headline: word(listing["headline"], h.display_name), note: word(listing["note"]),
    boundaries: fromTerms(listing["boundaries"]),
    when: listing["timing"],
    status: "on",
  };
  return {
    ...state,
    households: state.households.map((item) => item.id === old.id ? h : item),
    listings: [...state.listings.filter((item) => item.household_id !== old.id || item.retired), l],
  };
}
