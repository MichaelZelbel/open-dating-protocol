// The most Cherishly keeps of the words a profile's Open Dating record holds. A record is written by
// its owner (or by another app), so nothing in it is trusted to be short: every field copied into
// Cherishly is cut to these sizes first, whether it comes from the member's own Space (projectLink)
// or from a peer home (remoteProjection). What is kept is shown to others and read by the text
// check on every change, so an unbounded field would cost on every save.
import { normalizeMeet } from "./listing.ts";

type Value = Record<string, unknown>;

export const LIMITS = {
  displayName: 160,
  about: 2000,
  homeBase: 160,
  name: 40,
  pronouns: 80,
  orientation: 120,
  genders: 6,
  interests: 30,
  boundaries: 12,
  /** One open-vocabulary word: a gender, an interest, a boundary. */
  term: 80,
  headline: 80,
  note: 400,
  /** City, other virtual place, game. */
  place: 160,
  /** Couple mix, open to, where: Cherishly's own words, a few dozen at most. */
  choices: 24,
  choice: 40,
} as const;

/** Half of a character with no other half: Postgres refuses JSON that holds one. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** How many characters a string has, counted as Postgres's char_length counts them. */
export const charCount = (text: string): number => Array.from(text).length;

/**
 * A string cut to `max` characters; anything else is "". A character is a code point, as
 * Postgres's char_length counts it, so every limit here means what the database's own checks mean.
 * The cut never lands inside a character: half an emoji makes Postgres refuse the whole write, and
 * the feed would stop at that record. A stray half the record already held becomes U+FFFD. Only
 * the kept part is read, so a huge string costs no more than a short one.
 */
export function capText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  let end = value.length;
  // a string has at most as many characters as UTF-16 units, so a short one is kept whole
  if (value.length > max) {
    end = 0;
    let count = 0;
    for (const character of value) {
      if (count >= max) break;
      end += character.length;
      count += 1;
    }
  }
  return value.slice(0, end).replace(LONE_SURROGATE, "\uFFFD");
}

/**
 * Open-vocabulary terms (`[{ value }]`) as plain words: at most `maxItems`, each cut to `maxLength`.
 * The list is read only as far as it is kept, so a huge list costs nothing more than a short one.
 */
export function capTerms(
  value: unknown,
  maxItems: number,
  maxLength: number = LIMITS.term,
): string[] {
  if (!Array.isArray(value)) return [];
  const words: string[] = [];
  for (const item of value) {
    if (words.length >= maxItems) break;
    if (!item || typeof item !== "object" || typeof (item as Value).value !== "string") continue;
    const word = capText((item as Value).value, maxLength);
    if (word) words.push(word);
  }
  return words;
}

/** An adult's age, or 0 when the record does not give one Cherishly can store. */
export const capAge = (value: unknown): number =>
  typeof value === "number" && Number.isInteger(value) && value >= 18 && value <= 120 ? value : 0;

const choices = (value: unknown): string[] =>
  capTerms(value, LIMITS.choices, Number.MAX_SAFE_INTEGER)
    .filter((word) => charCount(word) <= LIMITS.choice)
    .map((word) => word.replaceAll("-", "_"));

/** One person's words, as Cherishly stores them (the name is cut by its caller). */
export function personFields(person: Value) {
  const genders = capTerms(person.genders, LIMITS.genders);
  return {
    age: capAge(person.age),
    genders: genders.length ? genders : ["Another word"],
    pronouns: capText(person.pronouns, LIMITS.pronouns) || null,
    orientation: capText(person.orientation, LIMITS.orientation) || null,
    boundaries: capTerms(person.boundaries, LIMITS.boundaries),
    interests: capTerms(person.interests, LIMITS.interests),
  };
}

/**
 * A person's name as the database keeps it (1 to 40 characters, trimmed), or null when the record
 * gives none worth keeping: missing, empty or only spaces.
 */
export function personName(value: unknown): string | null {
  const name = capText(capText(value, 10_000).trim(), LIMITS.name).trim();
  return name ? name : null;
}

/** The name of a person first made from a Space record: "Member" when it has none, spaces only included. */
export function newPersonName(value: unknown): string {
  return personName(value) ?? "Member";
}

/**
 * What a refresh of the member's own Space writes to one person. A record with a blank name keeps
 * the name Cherishly already has: the database refuses an empty one, and that refusal would stop
 * the whole profile's refresh.
 */
export function personUpdate(person: Value) {
  const name = personName(person.name);
  return { ...(name ? { name } : {}), ...personFields(person) };
}

/** The profile's own words beside its name. */
export function householdText(profile: Value) {
  return {
    about: capText(profile.about, LIMITS.about),
    home_base: capText(profile.homeBase, LIMITS.homeBase) || null,
  };
}

/**
 * A listing's audience in Cherishly's words. Read whole, as the check that a listing names an
 * audience reads it: normalizeMeet keeps only Cherishly's own 24 words, so the result is small.
 */
export const listingMeet = (listing: Value | undefined): string[] =>
  normalizeMeet(capTerms(listing?.meet, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER));

/** A listing's fields, as Cherishly stores them. */
export function listingFields(listing: Value) {
  const headline = capText(capText(listing.headline, 10_000).trim(), LIMITS.headline);
  const radius = listing.radiusKm;
  return {
    meet: listingMeet(listing),
    couple_mix: choices(listing.coupleMix),
    open_to: choices(listing.openTo),
    places: choices(listing.where),
    city: capText(listing.city, LIMITS.place) || null,
    radius_km:
      typeof radius === "number" && Number.isInteger(radius) && radius >= 1 && radius <= 500
        ? radius
        : null,
    other_vr: capText(listing.otherVr, LIMITS.place) || null,
    game: capText(listing.game, LIMITS.place) || null,
    // the database's own check: char_length(headline) between 3 and 80
    headline: charCount(headline) >= 3 ? headline : "Open Dating profile",
    note: capText(listing.note, LIMITS.note),
    boundaries: capTerms(listing.boundaries, LIMITS.boundaries),
    timing: listing.timing,
  };
}
