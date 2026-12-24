// Reciprocal matching (SPEC.md §9). A sees B only when each profile is in the other's "who to
// meet", they share a place, and what they are open to fits together. Pure functions, both doors.
import type {
  CoupleMix,
  Household,
  Like,
  LikeKind,
  Listing,
  Meet,
  OpenTo,
  Person,
  Place,
} from "./types";

export const PLACE_LABEL: Record<Place, string> = {
  in_person: "In person",
  vrchat: "VRChat",
  resonite: "Resonite",
  chilloutvr: "ChilloutVR",
  second_life: "Second Life",
  other_vr: "Another VR world",
  game: "A game",
  call: "Voice or video call",
};

export const VR_PLACES: Place[] = ["vrchat", "resonite", "chilloutvr", "second_life", "other_vr"];

export const SINGLE_OPEN: OpenTo[] = ["friendship", "talk_flirt", "dating", "casual", "serious"];
export const HOUSEHOLD_OPEN: OpenTo[] = [
  "social",
  "friendship",
  "flirting",
  "soft_swap",
  "full_swap",
  "same_room",
];
/** Offered to every kind of profile, whoever it would like to meet; each matches only itself, across singles, couples and groups. */
export const EVERYONE_OPEN: OpenTo[] = ["massage_tantra"];

// The words a person can pick for "I am" and a seeker can pick for "who would you like to meet",
// in two labelled groups. Matching is an overlap of exact words: nothing is grouped (a Femboy is
// not a Man here, and a Drone is not a Robot). A person ticks as many as fit, up to MAX_GENDERS.
export const GENDER_WORDS = [
  "Woman",
  "Man",
  "Trans woman (MTF)",
  "Trans man (FTM)",
  "Non-binary",
  "Genderqueer",
  "Genderfluid",
  "Agender",
  "Bigender",
  "Two-spirit",
  "Femboy",
  "Tomboy",
  "Demigirl",
  "Demiboy",
  "Questioning",
  "Catgender",
  "Xenogender", // the umbrella for doggender and similar
];
/** The second group: words about what a person is that are not a gender word. */
export const ALSO_WORDS = ["Furry", "Robot", "Drone", "Cyborg"];
/** Every listed word, Gender group first. Nothing in matching assumes a word is a gender. */
export const I_AM_WORDS: string[] = [...GENDER_WORDS, ...ALSO_WORDS];
export const WORD_GROUPS: { label: string; words: string[] }[] = [
  { label: "Gender", words: GENDER_WORDS },
  { label: "Also", words: ALSO_WORDS },
];

// A person's own word is stored as typed; for matching it counts as "Another word".
export const ANOTHER_WORD = "Another word";
export const MAX_GENDERS = 6;
/** every choice a seeker has for people (not couples or groups), and what "Anyone" selects */
export const MEET_PEOPLE: string[] = [...I_AM_WORDS, ANOTHER_WORD];
export const MEET_ALL: string[] = [...MEET_PEOPLE, "couples", "groups"];

const ALIASES: Record<string, string> = {
  "trans woman": "Trans woman (MTF)",
  "trans man": "Trans man (FTM)",
  nonbinary: "Non-binary",
  "non binary": "Non-binary",
};
// The old group names of "who to meet", still accepted as aliases (not as groups: one word each).
const OLD_MEET: Record<string, string> = { women: "Woman", men: "Man", nonbinary: "Non-binary" };

/** The listed word a text spells (any case), else the text as typed. */
export function canonWord(w: string): string {
  const t = w.trim();
  const low = t.toLowerCase();
  return I_AM_WORDS.find((x) => x.toLowerCase() === low) ?? ALIASES[low] ?? t;
}

/** One entry of "who to meet" as stored, or null when it is none of the choices. */
export function normMeet(m: unknown): string | null {
  if (typeof m !== "string") return null;
  const low = m.trim().toLowerCase();
  if (low === "couples" || low === "groups") return low;
  if (low === ANOTHER_WORD.toLowerCase()) return ANOTHER_WORD;
  return OLD_MEET[low] ?? ALIASES[low] ?? I_AM_WORDS.find((x) => x.toLowerCase() === low) ?? null;
}

/** What a stored word counts as in matching: itself, or "Another word" for a person's own word. */
export function genderToken(w: string): string {
  return I_AM_WORDS.includes(w) ? w : ANOTHER_WORD;
}

export function personTokens(p: Pick<Person, "genders">): string[] {
  return [...new Set(p.genders.map(genderToken))];
}

// Couple types, from the exact words of the two people (a Trans woman is not a "woman" here).
export function coupleMixes(people: Pick<Person, "genders">[]): CoupleMix[] {
  const [a, b] = people;
  if (people.length !== 2 || !a || !b) return [];
  const has = (p: Pick<Person, "genders">, w: string) => p.genders.includes(w);
  const out: CoupleMix[] = [];
  if ((has(a, "Woman") && has(b, "Man")) || (has(a, "Man") && has(b, "Woman")))
    out.push("woman_man");
  if (has(a, "Woman") && has(b, "Woman")) out.push("two_women");
  if (has(a, "Man") && has(b, "Man")) out.push("two_men");
  return out;
}

// Does the listing's "who to meet" include this profile?
export function listingWelcomes(listing: Listing, viewer: Household): boolean {
  if (viewer.kind === "single") {
    const p = viewer.people[0];
    return Boolean(p) && personTokens(p as Person).some((t) => listing.meet.includes(t));
  }
  if (viewer.kind === "group") return listing.meet.includes("groups");
  if (!listing.meet.includes("couples")) return false;
  const wanted = listing.couple_mix ?? [];
  if (wanted.length === 0) return true;
  return coupleMixes(viewer.people).some((m) => wanted.includes(m));
}

const lower = (s: string | undefined) => (s ?? "").trim().toLowerCase();

// Places both listings name. In person counts only in the same city.
export function sharedPlaces(a: Listing, b: Listing): Place[] {
  return a.where.filter((p) => {
    if (!b.where.includes(p)) return false;
    if (p === "in_person") return Boolean(a.city) && lower(a.city) === lower(b.city);
    return true;
  });
}

const has = (list: OpenTo[], v: OpenTo) => list.includes(v);
const overlap = (a: OpenTo[], b: OpenTo[], within: OpenTo[]) =>
  within.filter((x) => has(a, x) && has(b, x));

/** Only the values the instance offers count; with no list given, every value does. */
const offeredOnly = <T extends Pick<Listing, "open_to">>(l: T, offered?: readonly OpenTo[]): T =>
  offered ? { ...l, open_to: l.open_to.filter((o) => offered.includes(o)) } : l;

/** A value as a person reads it; one this app does not know (from another app) shows as stored. */
export const openToLabel = (o: string): string => OPEN_TO_LABEL[o as OpenTo] ?? o;

// What both sides are open to, or null when it does not fit. `a` belongs to `ah`, `b` to `bh`.
// `offered` is the instance's list of "open to" values (the database applies the same rule).
export function openToFit(
  a: Listing,
  ah: Household,
  b: Listing,
  bh: Household,
  offered?: readonly OpenTo[],
): OpenTo[] | null {
  a = offeredOnly(a, offered);
  b = offeredOnly(b, offered);
  const o = [...(kindFit(a, ah, b, bh) ?? []), ...overlap(a.open_to, b.open_to, EVERYONE_OPEN)];
  return o.length ? o : null;
}

function kindFit(a: Listing, ah: Household, b: Listing, bh: Household): OpenTo[] | null {
  const aSingle = ah.kind === "single";
  const bSingle = bh.kind === "single";
  if (aSingle && bSingle) {
    const o = overlap(a.open_to, b.open_to, SINGLE_OPEN);
    return o.length ? o : null;
  }
  if (!aSingle && !bSingle) {
    const o = overlap(a.open_to, b.open_to, HOUSEHOLD_OPEN);
    return o.length ? o : null;
  }
  const [s, h, hh] = aSingle ? [a, b, bh] : [b, a, ah];
  const wants = hh.kind === "group" ? "group_fun" : "meet_couple";
  if (has(s.open_to, wants) && has(h.open_to, "invite_single")) return [wants, "invite_single"];
  if (has(s.open_to, "friendship") && (has(h.open_to, "friendship") || has(h.open_to, "social")))
    return ["friendship"];
  return null;
}

export const LIKE_KINDS: LikeKind[] = ["date", "friends"];
export const LIKE_KIND_LABEL: Record<LikeKind, string> = { date: "Date", friends: "Friends" };

// A single is open to friends with "friendship"; a couple or group with "friendship" or "social".
export function openToFriends(
  listing: Pick<Listing, "open_to">,
  h: Pick<Household, "kind">,
  offered?: readonly OpenTo[],
): boolean {
  const { open_to } = offeredOnly(listing, offered);
  return has(open_to, "friendship") || (h.kind !== "single" && has(open_to, "social"));
}

// The kinds of like that fit one pair of profiles that match: a date needs an open-to choice in
// common beyond friendship and social, friends needs both sides open to friends.
export function likeKindsFor(
  a: Listing,
  ah: Household,
  b: Listing,
  bh: Household,
  offered?: readonly OpenTo[],
): LikeKind[] {
  const kinds: LikeKind[] = [];
  if ((openToFit(a, ah, b, bh, offered) ?? []).some((o) => o !== "friendship" && o !== "social"))
    kinds.push("date");
  if (openToFriends(a, ah, offered) && openToFriends(b, bh, offered)) kinds.push("friends");
  return kinds;
}

// The kinds the viewer may send to `listing`: the union over the viewer's own listings that match it.
export function likeKinds(
  listing: Listing,
  owner: Household,
  viewer: Household,
  viewerListings: Listing[],
  offered?: readonly OpenTo[],
): LikeKind[] {
  const found = new Set<LikeKind>();
  for (const mine of viewerListings) {
    if (!listingsMatch(listing, owner, mine, viewer, offered).fits) continue;
    for (const k of likeKindsFor(listing, owner, mine, viewer, offered)) found.add(k);
  }
  return LIKE_KINDS.filter((k) => found.has(k));
}

export const likeKindOf = (k: Pick<Like, "kind">): LikeKind => k.kind ?? "date";

// What a match is: what the answer made of the like, else what the like said.
export const matchKindOf = (k: Pick<Like, "kind" | "answered_as">): LikeKind =>
  k.answered_as ?? likeKindOf(k);

// Pairs of boundaries that cannot both hold.
const CLASHES: [string, string][] = [
  ["full swap", "soft swap at most"],
  ["full swap", "no swapping"],
  ["voice on", "no voice on first date"],
  ["same room", "separate rooms"],
  ["clothed", "nude is fine"],
];

// Pairs one profile cannot hold together when it is saved (the older CLASHES only stop two profiles matching).
const OWN_CLASHES: [string, string][] = [["clothed", "nude is fine"]];

export function ownBoundaryClash(list: string[]): string | null {
  const l = list.map((s) => s.trim().toLowerCase());
  const pair = OWN_CLASHES.find(([x, y]) => l.includes(x) && l.includes(y));
  return pair ? `Choose "${cap(pair[0])}" or "${cap(pair[1])}", not both: they clash.` : null;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function boundaryClash(a: string[], b: string[]): string | null {
  const la = a.map((s) => s.toLowerCase());
  const lb = b.map((s) => s.toLowerCase());
  for (const [x, y] of CLASHES) {
    if ((la.includes(x) && lb.includes(y)) || (la.includes(y) && lb.includes(x)))
      return `${x} / ${y}`;
  }
  return null;
}

const householdBoundaries = (h: Household) => h.people.flatMap((p) => p.boundaries);

export type Fit = { fits: true; why: string } | { fits: false; reason: string };

// Does `listing` (of `owner`) fit `mine` (of `viewer`), both ways?
export function listingsMatch(
  listing: Listing,
  owner: Household,
  mine: Listing,
  viewer: Household,
  offered?: readonly OpenTo[],
): Fit {
  if (owner.id === viewer.id) return { fits: false, reason: "This is your own profile." };
  if (!listingWelcomes(listing, viewer))
    return { fits: false, reason: "This profile is for someone else." };
  if (!listingWelcomes(mine, owner))
    return { fits: false, reason: "Your profile is for someone else." };
  const places = sharedPlaces(listing, mine);
  if (places.length === 0) return { fits: false, reason: "No place in common." };
  const open = openToFit(listing, owner, mine, viewer, offered);
  if (!open) return { fits: false, reason: "What you are open to does not fit together." };
  const clash = boundaryClash(
    [...listing.boundaries, ...householdBoundaries(owner)],
    [...mine.boundaries, ...householdBoundaries(viewer)],
  );
  if (clash) return { fits: false, reason: `Boundaries clash (${clash}).` };
  return {
    fits: true,
    why: `You would like to meet each other, you can meet ${joinList(places.map((p) => placePhrase(listing, p)))}, and what you are open to fits: ${open.map((o) => openToLabel(o).toLowerCase()).join(", ")}.`,
  };
}

// Does `listing` fit the viewer, given the viewer's own live listings? With no listing of their own the
// viewer only needs to be welcome (one way); the browse says that a listing of their own narrows it.
export function fitsViewer(
  listing: Listing,
  owner: Household,
  viewer: Household,
  viewerListings: Listing[],
  offered?: readonly OpenTo[],
): Fit {
  if (owner.id === viewer.id) return { fits: false, reason: "This is your own profile." };
  if (viewerListings.length === 0) {
    return listingWelcomes(listing, viewer)
      ? { fits: true, why: "This profile welcomes a profile like yours." }
      : { fits: false, reason: "This profile is for someone else." };
  }
  let last: Fit = { fits: false, reason: "None of your profiles fits." };
  for (const mine of viewerListings) {
    const f = listingsMatch(listing, owner, mine, viewer, offered);
    if (f.fits) return f;
    last = f;
  }
  return last;
}

// "in VRChat", "in person in Hamburg", "in a game (theirs: A fantasy MMO)", "on a call"
export function placePhrase(listing: Pick<Listing, "other_vr" | "game" | "city">, p: Place): string {
  if (p === "in_person") return `in person in ${listing.city}`;
  if (p === "call") return "on a voice or video call";
  if (p === "game") return listing.game ? `in a game (theirs: ${listing.game})` : "in a game";
  if (p === "other_vr") return listing.other_vr ? `in ${listing.other_vr}` : "in another VR world";
  return `in ${PLACE_LABEL[p]}`;
}

export function placeName(listing: Pick<Listing, "other_vr" | "game">, p: Place): string {
  if (p === "other_vr" && listing.other_vr) return listing.other_vr;
  if (p === "game" && listing.game) return listing.game;
  return PLACE_LABEL[p];
}

export const OPEN_TO_LABEL: Record<OpenTo, string> = {
  friendship: "Friendship",
  talk_flirt: "Talk and flirt",
  dating: "Dating",
  casual: "Something casual",
  serious: "Something serious",
  meet_couple: "Meeting a couple",
  group_fun: "Group fun",
  social: "Social first",
  flirting: "Flirting",
  soft_swap: "Soft swap",
  full_swap: "Full swap",
  same_room: "Same room",
  invite_single: "Inviting a single",
  massage_tantra: "Massage and tantra (exchange, never paid)",
};

export const MASSAGE_TANTRA_NOTE =
  "Giving and receiving between equals. Money, donations and gifts are not allowed.";

/** A "who to meet" entry as a person reads it. */
export function meetLabel(m: Meet): string {
  if (m === "couples") return "Couples";
  if (m === "groups") return "Groups";
  return m;
}

export const COUPLE_MIX_LABEL: Record<CoupleMix, string> = {
  woman_man: "a woman and a man",
  two_women: "two women",
  two_men: "two men",
};

/** The words a person chose for themselves, as one line. */
export function genderText(p: Pick<Person, "genders">): string {
  return joinList(p.genders);
}

export function joinList(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

// The values that are not about dating or intimacy. An instance that offers only these (walking,
// friends, hangouts) is "plain": no massage and tantra boundary words, no intimate tags, no date
// like. The database holds the same rule (private.intimate_offered).
const PLAIN_OPEN_TO: readonly string[] = ["friendship", "social", "group_fun"];
export const isPlain = (offered?: readonly string[]) =>
  offered !== undefined && !offered.some((o) => !PLAIN_OPEN_TO.includes(o));
