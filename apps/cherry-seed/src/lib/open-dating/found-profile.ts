// The profile a member brings with their own dating account (issue #331): what it says, which of its
// people is the member, and what this app needs to show it. The profile stays theirs; the app adds its
// own listing beside it, as every app does.
import type { FinishInput, Me } from "@/lib/cherishly/api";
import { stampDrafts } from "@/lib/cherishly/local-leftovers";
import { DRAFT_KEY } from "@/lib/draft";
import { draftFromGenders } from "@/lib/genders";
import {
  householdInputSchema,
  listingInputSchema,
  type HouseholdInputData,
} from "@/protocol/actions";
import { COUPLE_MIX_LABEL, normMeet, OPEN_TO_LABEL, PLACE_LABEL } from "@/protocol/matching";
import { portableInterests, splitPortableInterests } from "@/protocol/tags";
import type { Household, HouseholdKind, Person } from "@/protocol/types";
import type { SpaceConnection } from "./auth";
import { validTiming } from "./bridge";
import { LISTING_COLLECTION, PROFILE_COLLECTION, profileRecord, type RecordValue } from "./space";

export type FoundPerson = { name: string; age: number | null };
export type FoundProfile = { name: string; people: FoundPerson[]; record: RecordValue };

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const terms = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.map((term) => text((term as { value?: unknown } | null)?.value)).filter(Boolean)
    : [];
const peopleOf = (record: RecordValue): RecordValue[] =>
  Array.isArray(record["people"]) ? (record["people"] as RecordValue[]) : [];
const ageOf = (person: RecordValue) =>
  typeof person["age"] === "number" && Number.isInteger(person["age"]) ? person["age"] : null;

/** The profile in the member's account, or null when the account has none. */
export async function findProfile(connection: SpaceConnection): Promise<FoundProfile | null> {
  const record = await connection.space.getProfile(connection.did);
  const people = record ? peopleOf(record) : [];
  if (!record || !people.length) return null;
  return {
    name: text(record["displayName"]) || people.map((person) => text(person["name"])).join(" & "),
    people: people.map((person) => ({
      name: text(person["name"]) || "Someone without a name",
      age: ageOf(person),
    })),
    record,
  };
}

/** A changed profile must be looked at again before anything is connected to one of its people. */
export class ProfileChanged extends Error {
  constructor() {
    super("Your profile was just changed somewhere else. Look at it again, then choose once more.");
  }
}

/**
 * Says in the profile which of its people is the member. Every person gets the lasting mark other apps
 * and this one tell them apart by, if they have none yet, and the member the age their login states.
 */
export async function claimPerson(
  connection: SpaceConnection,
  found: FoundProfile,
  index: number,
  age: number,
): Promise<{ key: string; record: RecordValue }> {
  const latest = await connection.space.getProfile(connection.did);
  if (!latest || JSON.stringify(peopleOf(latest)) !== JSON.stringify(peopleOf(found.record)))
    throw new ProfileChanged();
  const used = new Set<string>();
  let changed = false;
  const people = peopleOf(latest).map((person, position) => {
    let key = typeof person["memberKey"] === "string" ? person["memberKey"] : "";
    if (!key || used.has(key)) {
      key = `c-${crypto.randomUUID().replaceAll("-", "")}`;
      changed = true;
    }
    used.add(key);
    if (position !== index) return { ...person, memberKey: key };
    if (person["age"] !== age) changed = true;
    return { ...person, memberKey: key, age };
  });
  const record = { ...latest, people };
  if (changed) await connection.space.putRawRecord(connection.did, PROFILE_COLLECTION, record);
  return { key: String(people[index]?.memberKey ?? ""), record };
}

/** What the member told another app about who they would like to meet: its newest listing. */
export async function otherListing(connection: SpaceConnection): Promise<RecordValue | null> {
  const listings = (await connection.space.listRecords(connection.did, LISTING_COLLECTION))
    .map(({ value }) => value)
    .filter((value) => value["status"] === "on" && validTiming(value["timing"]))
    .sort((a, b) => text(b["createdAt"]).localeCompare(text(a["createdAt"])));
  return listings[0] ?? null;
}

const PARTNER = "member:";
const known = (words: string[], labels: object) =>
  words.map((word) => word.replaceAll("-", "_")).filter((word) => Object.hasOwn(labels, word));

function answersOf(record: RecordValue, listing: RecordValue | null, ownerKey: string) {
  const people = peopleOf(record);
  const partners = people.filter((person) => person["memberKey"] !== ownerKey);
  const kind: HouseholdKind =
    partners.length === 0
      ? "single"
      : partners.length > 1 || record["kind"] === "group"
        ? "group"
        : "couple";
  const timing = listing?.["timing"];
  const where = known(terms(listing?.["where"]), PLACE_LABEL);
  return {
    kind,
    owner: people.find((person) => person["memberKey"] === ownerKey),
    partners,
    about: text(record["about"]),
    home_base: text(record["homeBase"]),
    meet: terms(listing?.["meet"])
      .map(normMeet)
      .filter((word): word is string => word !== null),
    couple_mix: known(terms(listing?.["coupleMix"]), COUPLE_MIX_LABEL),
    open_to: known(terms(listing?.["openTo"]), OPEN_TO_LABEL),
    where,
    city: text(listing?.["city"]),
    radius: typeof listing?.["radiusKm"] === "number" ? listing["radiusKm"] : 30,
    other_vr: text(listing?.["otherVr"]),
    game: text(listing?.["game"]),
    headline: text(listing?.["headline"]) || text(record["displayName"]),
    boundaries: terms(listing?.["boundaries"]),
    when: validTiming(timing) ? timing : ({ kind: "open" } as const),
  };
}

/**
 * Everything this app asks for a new profile, taken from the profile and listing the member already
 * has, or null when something is missing. The database still checks every word of it.
 */
export function readyAnswers(
  record: RecordValue,
  listing: RecordValue | null,
  ownerKey: string,
): FinishInput | null {
  const known = answersOf(record, listing, ownerKey);
  if (
    !listing ||
    !known.owner ||
    !known.meet.length ||
    !known.open_to.length ||
    !known.where.length
  )
    return null;
  // the names must stay exactly as they are: they tell the server who is who
  if (known.partners.some((person) => person["name"] !== text(person["name"]))) return null;
  const household = householdInputSchema.safeParse({
    kind: known.kind,
    me: { genders: terms(known.owner["genders"]) },
    partners: known.partners.map((person) => ({
      name: text(person["name"]),
      genders: terms(person["genders"]),
      ...(ageOf(person) === null ? {} : { age: ageOf(person) }),
    })),
    about: known.about,
    home_base: known.home_base,
  });
  const answers = listingInputSchema.safeParse({
    meet: known.meet,
    ...(known.couple_mix.length ? { couple_mix: known.couple_mix } : {}),
    open_to: known.open_to,
    where: known.where,
    ...(known.where.includes("in_person") ? { city: known.city, radius_km: known.radius } : {}),
    ...(known.other_vr ? { other_vr: known.other_vr } : {}),
    ...(known.game ? { game: known.game } : {}),
    headline: known.headline.length < 3 ? "Hello" : known.headline.slice(0, 80),
    note: "",
    boundaries: known.boundaries,
    when: known.when,
  });
  return household.success && answers.success
    ? { household: household.data, listing: answers.data, keep_profile: true }
    : null;
}

/** Puts what the profile says into the profile questions, so that only what is missing is asked. */
export function draftFromFound(
  record: RecordValue,
  listing: RecordValue | null,
  ownerKey: string,
  accountId: string | null,
): void {
  const { owner, partners, when: _when, radius, ...known } = answersOf(record, listing, ownerKey);
  const person = (source: RecordValue | undefined) => ({
    name: text(source?.["name"]),
    genders: draftFromGenders(terms(source?.["genders"])),
    ...splitPortableInterests(terms(source?.["interests"])),
  });
  const draft = {
    ...known,
    radius,
    me: person(owner),
    partners: partners.map((partner) => ({
      ...person(partner),
      id: `${PARTNER}${String(partner["memberKey"])}`,
      age: String(ageOf(partner) ?? ""),
    })),
    when: "open",
  };
  try {
    stampDrafts(accountId);
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify({ draft, step: 0 }));
  } catch {
    // storage blocked: the questions simply start empty
  }
}

/** The household as the database takes it: it has no people yet, so nobody has a number there. */
export function withoutFoundIds(household: HouseholdInputData): HouseholdInputData {
  return {
    ...household,
    partners: household.partners.map(({ id, ...partner }) =>
      id && !id.startsWith(PARTNER) ? { ...partner, id } : partner,
    ),
  };
}

/**
 * The member's own profile with their answers in it. Pictures, and everything other apps wrote there,
 * stay; so does the name they use in it.
 */
export function profileWithAnswers(
  record: RecordValue,
  household: HouseholdInputData,
  me: Pick<Me, "person_id" | "name" | "age">,
  ownerKey: string,
): RecordValue {
  const before = new Map(peopleOf(record).map((person) => [String(person["memberKey"]), person]));
  const keys: Record<string, string> = {};
  const edits = new Map<string, readonly string[]>();
  const person = (
    id: string,
    key: string,
    name: string,
    age: number,
    answers: {
      genders?: string[] | undefined;
      tags?: string[] | undefined;
      interests?: string[] | undefined;
    },
  ): Person => {
    keys[id] = key;
    const old = before.get(key);
    const interests = splitPortableInterests(terms(old?.["interests"]));
    if (answers.tags || answers.interests) edits.set(id, portableInterests(interests));
    return {
      id,
      name,
      age,
      joined: id === me.person_id,
      genders: answers.genders ?? terms(old?.["genders"]),
      boundaries: terms(old?.["boundaries"]),
      ...(text(old?.["pronouns"]) ? { pronouns: text(old?.["pronouns"]) } : {}),
      ...(text(old?.["orientation"]) ? { orientation: text(old?.["orientation"]) } : {}),
      tags: answers.tags ?? interests.tags ?? [],
      interests: answers.interests ?? interests.interests,
    } as Person;
  };
  const owner = before.get(ownerKey);
  const people = [
    person(me.person_id, ownerKey, text(owner?.["name"]) || me.name, me.age, household.me),
    ...household.partners.map((partner, index) => {
      const key = partner.id?.startsWith(PARTNER) ? partner.id.slice(PARTNER.length) : "";
      return person(
        `partner-${index}`,
        before.has(key) ? key : `c-${crypto.randomUUID().replaceAll("-", "")}`,
        partner.name,
        partner.age ?? 0,
        partner,
      );
    }),
  ];
  const samePeople =
    people.length === before.size && people.every(({ id }) => before.has(keys[id] ?? ""));
  return profileRecord(
    {
      id: "space-self",
      kind: household.kind,
      display_name:
        (samePeople && text(record["displayName"])) || people.map(({ name }) => name).join(" & "),
      people,
      about: household.about ?? text(record["about"]),
      home_base: household.home_base ?? text(record["homeBase"]),
    } as Household,
    record,
    keys,
    edits,
  );
}
