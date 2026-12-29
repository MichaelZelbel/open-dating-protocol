// Every action of the protocol lives here, once. The app (the people door) and the MCP server
// (the assistant door) call exactly these functions with a different `door` argument, so the two
// can never drift apart: same checks, same limits, same records.
//
// v2 (SPEC.md §9): every call acts for one person, `ctx.actor`, taken from the session or the
// assistant's key. Their profile is looked up from the state on every call.
import { appName } from "@/config/settings";
import {
  ANOTHER_WORD,
  EVERYONE_OPEN,
  HOUSEHOLD_OPEN,
  MAX_GENDERS,
  MEET_ALL,
  openToLabel,
  SINGLE_OPEN,
  canonWord,
  fitsViewer,
  joinList,
  likeKindOf,
  likeKinds,
  listingsMatch,
  matchKindOf,
  normMeet,
  openToFriends,
  ownBoundaryClash,
} from "./matching";
import {
  DEFAULT_LIKES_PER_DAY,
  DECLINED_BEFORE_REFUSAL,
  FICTIONAL_SAMPLE_REFUSAL,
  MESSAGES_PER_DAY,
  MESSAGES_PER_MINUTE,
  ProtocolError,
  cleanMessage,
  dailyLimitRefusal,
  isLive,
  likesLeft,
  validateReason,
} from "./rules";
import type { Store } from "./store";
import type {
  ActivityEntry,
  Conversation,
  ConversationView,
  CoupleMix,
  Door,
  Household,
  HouseholdKind,
  Like,
  LikeKind,
  Listing,
  ListingWhen,
  Mandate,
  Meet,
  Message,
  MessageView,
  OpenTo,
  Person,
  Place,
  State,
} from "./types";

export type Ctx = { store: Store; now?: () => Date; actor?: string | null };

const nowOf = (ctx: Ctx) => (ctx.now ? ctx.now() : new Date());

export const PLACES: Place[] = [
  "in_person",
  "vrchat",
  "resonite",
  "chilloutvr",
  "second_life",
  "other_vr",
  "game",
  "call",
];
export const COUPLE_MIXES: CoupleMix[] = ["woman_man", "two_women", "two_men"];
export const SINGLE_OPEN_ALL: OpenTo[] = [
  ...SINGLE_OPEN,
  "meet_couple",
  "group_fun",
  ...EVERYONE_OPEN,
];
export const HOUSEHOLD_OPEN_ALL: OpenTo[] = [...HOUSEHOLD_OPEN, "invite_single", ...EVERYONE_OPEN];

// Example profiles whose people always answer a like with "Not this time".
export const DECLINERS = new Set(["hh_nyx"]);

const ACTIVITY_PER_HOUSEHOLD = 40;
const ACTIVITY_TOTAL = 2000;

// ---------------------------------------------------------------------------------------------
// helpers

export function uid(prefix: string): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const rand = [...bytes].map((b) => b.toString(36).padStart(2, "0")).join("");
  return `${prefix}_${rand}${Date.now().toString(36).slice(-3)}`;
}

function actorOf(ctx: Ctx): string {
  if (!ctx.actor) throw new ProtocolError("not_signed_in", "Sign in first.");
  return ctx.actor;
}

export function householdOfPerson(state: State, personId: string | null | undefined) {
  if (!personId) return null;
  return state.households.find((h) => h.people.some((p) => p.id === personId)) ?? null;
}

export function findPerson(
  state: State,
  personId: string,
): { person: Person; household: Household } | null {
  for (const h of state.households) {
    const p = h.people.find((x) => x.id === personId);
    if (p) return { person: p, household: h };
  }
  return null;
}

function mine(state: State, ctx: Ctx): { person: Person; household: Household } {
  const found = findPerson(state, actorOf(ctx));
  if (!found) {
    throw new ProtocolError(
      "no_household",
      "Your account has no profile yet. Your person creates it in the app at /profile/new; until then this does not work.",
    );
  }
  return found;
}

function householdOf(state: State, id: string): Household {
  const h = state.households.find((x) => x.id === id);
  if (!h) throw new ProtocolError("unknown_household", `Unknown profile ${id}.`);
  return h;
}

export function mandateOf(state: State, personId: string | null | undefined): Mandate {
  const m = state.mandates.find((x) => x.person_id === personId);
  if (m) return m;
  return {
    person_id: personId ?? "",
    may: {
      browse: false,
      post_listings: false,
      send_likes: false,
      answer_likes: false,
      chat: false,
      say_yes: false,
    },
    likes_per_day: DEFAULT_LIKES_PER_DAY,
  };
}

function requireMay(state: State, ctx: Ctx, door: Door, what: keyof Mandate["may"], label: string) {
  if (door !== "assistant") return;
  if (!mandateOf(state, ctx.actor).may[what]) {
    throw new ProtocolError(
      "not_permitted",
      `Your person has not allowed the assistant to ${label}. Only they can change that, on Your account in the app.`,
    );
  }
}

function requirePerson(door: Door, what: string) {
  if (door === "assistant") {
    throw new ProtocolError(
      "only_a_person",
      `Only a person can ${what}. Ask your person to do it in the app.`,
    );
  }
}

function log(
  state: State,
  household: Household,
  personId: string | undefined,
  door: Door,
  text: string,
  now: Date,
) {
  const entry: ActivityEntry = {
    id: uid("act"),
    at: now.toISOString(),
    door,
    household_id: household.id,
    ...(personId ? { person_id: personId } : {}),
    text,
  };
  state.activity.unshift(entry);
  let n = 0;
  state.activity = state.activity.filter(
    (a) => a.household_id !== household.id || ++n <= ACTIVITY_PER_HOUSEHOLD,
  );
  if (state.activity.length > ACTIVITY_TOTAL) state.activity.length = ACTIVITY_TOTAL;
  household.last_active = now.toISOString();
}

const nameOf = (state: State, id: string) => findPerson(state, id)?.person.name ?? "Someone";

// An account has one profile (2026-11-16): the one that is not retired. An older extra profile was
// put away, not deleted, so the likes and chats that point at it stay.
export function profileOf(state: State, householdId: string | null | undefined): Listing | null {
  if (!householdId) return null;
  return state.listings.find((l) => l.household_id === householdId && !l.retired) ?? null;
}

export function liveListingsOf(state: State, h: Household, now: Date): Listing[] {
  return state.listings.filter((l) => l.household_id === h.id && isLive(l, now));
}

export function listingIsLive(state: State, listing: Listing, now: Date): boolean {
  return state.households.some((x) => x.id === listing.household_id) && isLive(listing, now);
}

// Who may see a listing on the browse. Example listings: everyone (narrowed by fit once the viewer has
// an account). A real profile's listing: only a signed-in person with an account of their own, and only
// when it fits them (both ways once they have a listing; one way, it welcomes them, before).
export function listingVisibleTo(
  state: State,
  listing: Listing,
  owner: Household,
  viewer: Household | null,
  viewerListings: Listing[],
  now: Date,
): { visible: boolean; why?: string } {
  if (!isLive(listing, now)) return { visible: false };
  if (viewer?.id === owner.id) return { visible: true };
  if (!viewer) return { visible: Boolean(owner.example) };
  const fit = fitsViewer(listing, owner, viewer, viewerListings, state.choices?.open_to);
  return fit.fits ? { visible: true, why: fit.why } : { visible: false };
}

// ---------------------------------------------------------------------------------------------
// reading

export function whoami(ctx: Ctx) {
  const state = settle(ctx);
  const now = nowOf(ctx);
  const actor = actorOf(ctx);
  const found = findPerson(state, actor);
  const mandate = mandateOf(state, actor);
  return {
    person: found ? found.person : { id: actor },
    household: found ? found.household : null,
    mandate,
    likes_left_today: found ? likesLeft(state.likes, mandate, found.household.id, now) : 0,
  };
}

export function likesLeftToday(
  state: State,
  personId: string,
  now: Date,
): { left: number; per_day: number } {
  const mandate = mandateOf(state, personId);
  const h = householdOfPerson(state, personId);
  return {
    left: h ? likesLeft(state.likes, mandate, h.id, now) : 0,
    per_day: mandate.likes_per_day,
  };
}

export type BrowseFilter = { kinds?: HouseholdKind[]; where?: Place[] };
export type BrowseItem = { listing: Listing; household: Household; why?: string };

// The board a person sees. Signed out, or without an account yet: only the example profiles. With
// an account: every live listing that is not their own and fits them both ways (with no listing of their
// own: every listing that welcomes their profile). Assistants never get this; they use
// findMatchingListings.
export function browseListings(
  state: State,
  now: Date,
  viewerId: string | null,
  filter: BrowseFilter = {},
): BrowseItem[] {
  const viewer = householdOfPerson(state, viewerId);
  const myListings = viewer ? liveListingsOf(state, viewer, now) : [];
  const out: BrowseItem[] = [];
  for (const listing of state.listings) {
    const household = state.households.find((h) => h.id === listing.household_id);
    if (!household || household.id === viewer?.id) continue;
    const seen = listingVisibleTo(state, listing, household, viewer, myListings, now);
    if (!seen.visible) continue;
    if (filter.kinds?.length && !filter.kinds.includes(household.kind)) continue;
    if (filter.where?.length) {
      const wanted = filter.where;
      if (!listing.where.some((w) => wanted.includes(w))) continue;
    }
    out.push({ listing, household, ...(seen.why ? { why: seen.why } : {}) });
  }
  out.sort((a, b) => b.listing.last_confirmed_at.localeCompare(a.listing.last_confirmed_at));
  return out;
}

export function findMatchingListings(
  ctx: Ctx,
  door: Door,
  input: { open_to?: OpenTo; where?: Place; limit?: number } = {},
) {
  const state = settle(ctx);
  const now = nowOf(ctx);
  requireMay(state, ctx, door, "browse", "look for matching listings");
  const offeredTerms = OPEN_TO_ALL.filter(
    (o) => !state.choices || state.choices.open_to.includes(o),
  );
  if (input.open_to !== undefined && !offeredTerms.includes(input.open_to)) {
    throw new ProtocolError("bad_input", `open_to must be one of ${offeredTerms.join(", ")}.`);
  }
  if (input.where !== undefined && !PLACES.includes(input.where)) {
    throw new ProtocolError("bad_input", `where must be one of ${PLACES.join(", ")}.`);
  }
  const limit = Math.min(Math.max(Math.floor(input.limit ?? 5), 1), 10);
  const { household: viewer } = mine(state, ctx);
  const liked = new Set(
    state.likes
      .filter((k) => k.from_household_id === viewer.id && k.status !== "withdrawn")
      .map((k) => k.listing_id),
  );
  const out: { listing: Listing; household: Household; why_it_fits: string }[] = [];
  for (const item of browseListings(state, now, ctx.actor ?? null)) {
    if (liked.has(item.listing.id)) continue;
    if (input.open_to && !item.listing.open_to.includes(input.open_to)) continue;
    if (input.where && !item.listing.where.includes(input.where)) continue;
    out.push({
      listing: item.listing,
      household: item.household,
      why_it_fits: item.why ?? "It welcomes a profile like yours.",
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function getListing(ctx: Ctx, door: Door, listingId: string) {
  const state = settle(ctx);
  const now = nowOf(ctx);
  requireMay(state, ctx, door, "browse", "read listings");
  const listing = state.listings.find((l) => l.id === listingId);
  const owner = listing ? state.households.find((h) => h.id === listing.household_id) : undefined;
  const own = owner?.people.some((p) => p.id === ctx.actor);
  const viewer = householdOfPerson(state, ctx.actor);
  const viewerListings = viewer ? liveListingsOf(state, viewer, now) : [];
  if (
    !listing ||
    !owner ||
    (!own && !listingVisibleTo(state, listing, owner, viewer, viewerListings, now).visible)
  ) {
    throw new ProtocolError("not_found", `There is no listing ${listingId} on the browse.`);
  }
  return { listing, household: owner };
}

export function listLikes(ctx: Ctx, door: Door, direction: "incoming" | "outgoing") {
  const state = settle(ctx);
  requireMay(state, ctx, door, "browse", "read likes");
  if (direction !== "incoming" && direction !== "outgoing") {
    throw new ProtocolError("bad_input", 'direction must be "incoming" or "outgoing".');
  }
  const { household: h } = mine(state, ctx);
  return state.likes
    .filter((k) =>
      direction === "incoming" ? k.to_household_id === h.id : k.from_household_id === h.id,
    )
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((k) => ({
      ...k,
      kind: likeKindOf(k),
      listing: state.listings.find((l) => l.id === k.listing_id) ?? null,
      other_household: householdOf(
        state,
        direction === "incoming" ? k.from_household_id : k.to_household_id,
      ),
    }));
}

// What leaves the server for one viewer: the listings they may see on the browse (listingVisibleTo),
// their own profile (also where a like points at it), and the households their likes name. A
// listing of another household reaches them only while Browse would show it; a like keeps only a
// listing that was put away, which cannot change. Likes, mandates and activity only of their own household. (Chats are read apart: listConversations.)
export function viewFor(state: State, viewerId: string | null, now: Date): State {
  const mineH = householdOfPerson(state, viewerId);
  const myListings = mineH ? liveListingsOf(state, mineH, now) : [];
  const myId = mineH?.id ?? null;
  const likes = myId
    ? state.likes.filter((k) => k.from_household_id === myId || k.to_household_id === myId)
    : [];
  const related = new Set<string>();
  for (const k of likes) {
    related.add(k.from_household_id === myId ? k.to_household_id : k.from_household_id);
  }
  const likedListings = new Set(likes.map((k) => k.listing_id));
  const byId = new Map(state.households.map((h) => [h.id, h]));
  const listings = state.listings.filter((l) => {
    const owner = byId.get(l.household_id);
    if (!owner) return false;
    // a profile that was put away is listed only where a like points at it
    if (owner.id === myId) return !l.retired || likedListings.has(l.id);
    if (listingVisibleTo(state, l, owner, mineH, myListings, now).visible) return true;
    // a put-away listing cannot change any more, so it stays for the likes that point at it
    return Boolean(l.retired) && likedListings.has(l.id) && related.has(owner.id);
  });
  const withListings = new Set(listings.map((l) => l.household_id));
  const households = state.households.filter(
    (h) => h.id === myId || related.has(h.id) || withListings.has(h.id),
  );
  return {
    version: 2,
    households,
    listings,
    likes,
    mandates: state.mandates.filter((m) => m.person_id === viewerId),
    activity: state.activity.filter((a) => a.household_id === myId).slice(0, 20),
    script: Object.fromEntries(
      Object.entries(state.script).filter(([id]) =>
        likes.some((k) => k.id === id && k.from_household_id === myId),
      ),
    ),
  };
}

// ---------------------------------------------------------------------------------------------
// households

// What a person says they are: `genders`, the words they chose (1 to 6; a listed word or their own).
// The older `gender` (woman, man, nonbinary, other) with `gender_word` still works as an alias.
export type GenderFields = {
  genders?: string[] | undefined;
  gender?: string | undefined;
  gender_word?: string | undefined;
};

export type PersonInput = GenderFields & {
  name: string;
  /** optional; 0 or missing means not given */
  age?: number | undefined;
};

export type HouseholdInput = {
  kind: HouseholdKind;
  /** the acting person's own "I am"; name and age come from their account */
  me: GenderFields;
  partners: PersonInput[];
};

const SAY_WHAT = "Say what you are: choose at least one word.";
const SAY_WORD = "Say the word you use for yourself.";

export function cleanGenders(v: unknown): string[] {
  if (!Array.isArray(v) || v.length === 0) throw new ProtocolError("bad_input", SAY_WHAT);
  const out: string[] = [];
  for (const e of v) {
    if (typeof e !== "string") throw new ProtocolError("bad_input", "Each word is text.");
    const w = canonWord(e).slice(0, 40);
    if (w === "" || w === ANOTHER_WORD) throw new ProtocolError("bad_input", SAY_WORD);
    if (!out.includes(w)) out.push(w);
  }
  if (out.length > MAX_GENDERS) throw new ProtocolError("bad_input", "Choose at most 6 words.");
  return out;
}

// `genders`, or the old `gender` and `gender_word` read as exactly one word.
export function gendersOf(o: GenderFields): string[] {
  if (o.genders !== undefined) return cleanGenders(o.genders);
  const w = (o.gender_word ?? "").trim();
  if (w) return cleanGenders([w]);
  if (o.gender === "other") throw new ProtocolError("bad_input", SAY_WORD);
  const word =
    o.gender === "woman"
      ? "Woman"
      : o.gender === "man"
        ? "Man"
        : o.gender === "nonbinary"
          ? "Non-binary"
          : null;
  if (!word) throw new ProtocolError("bad_input", SAY_WHAT);
  return [word];
}

const hasGender = (o: GenderFields) => o.genders !== undefined || o.gender !== undefined;

// A partner's age is optional (0 = not given). Everyone on Cherishly is 18 or older.
export function partnerAge(age: unknown): number {
  if (age === undefined || age === null || age === "" || age === 0) return 0;
  const n = typeof age === "number" ? age : Number(age);
  if (!Number.isInteger(n)) throw new ProtocolError("bad_input", "An age is a number.");
  if (n < 18) throw new ProtocolError("bad_input", `Everyone on ${appName()} is 18 or older.`);
  if (n > 120) throw new ProtocolError("bad_input", "Check the age.");
  return n;
}

export function realDisplayName(people: Pick<Person, "name">[]): string {
  return joinList(people.map((p) => p.name));
}

// Makes the acting person's profile. Whoever runs the account speaks for it; partners are part
// of the profile and may get a login of their own later (an invite link), but need none.
export function setupHousehold(
  ctx: Ctx,
  door: Door,
  input: HouseholdInput,
  account: { name: string; age: number },
): Household {
  requirePerson(door, "set up a profile");
  const state = ctx.store.load();
  const now = nowOf(ctx);
  const actor = actorOf(ctx);
  if (householdOfPerson(state, actor)) {
    throw new ProtocolError(
      "has_household",
      "You already have an account. Change it on Your account.",
    );
  }
  const kinds: HouseholdKind[] = ["single", "couple", "group"];
  if (!kinds.includes(input.kind)) throw new ProtocolError("bad_input", "Choose who is coming.");
  const partners = input.partners ?? [];
  const want = input.kind === "single" ? 0 : input.kind === "couple" ? 1 : -1;
  if (want >= 0 && partners.length !== want) {
    throw new ProtocolError(
      "bad_input",
      input.kind === "single" ? "Just you: no partners." : "A couple is you and one partner.",
    );
  }
  if (input.kind === "group" && (partners.length < 2 || partners.length > 5)) {
    throw new ProtocolError("bad_input", "A group is you and two to five more people.");
  }
  const self: Person = {
    id: actor,
    name: account.name,
    age: account.age,
    genders: gendersOf(input.me),
    boundaries: [],
    interests: [],
    joined: true,
  };
  const people: Person[] = [self];
  for (const p of partners) {
    const name = (p.name ?? "").trim().slice(0, 40);
    if (!name) throw new ProtocolError("bad_input", "Every partner needs a name.");
    const person: Person = {
      id: uid("p"),
      name,
      age: partnerAge(p.age),
      genders: gendersOf(p),
      boundaries: [],
      interests: [],
      joined: false,
    };
    people.push(person);
  }
  const h: Household = {
    id: uid("hh"),
    kind: input.kind,
    display_name: realDisplayName(people),
    people,
    about: "",
    picture: "",
    picture_kind: "none",
    verified: false,
    last_active: now.toISOString(),
  };
  state.households.push(h);
  log(state, h, actor, door, "Set up the account.", now);
  ctx.store.save(state);
  return h;
}

// An invited partner joins with their own login. Called by the server once the invite checked out.
export function joinHousehold(
  state: State,
  personId: string,
  account: { name: string; age: number },
  now: Date,
): Household {
  const found = findPerson(state, personId);
  if (!found) throw new ProtocolError("not_found", "This invite has no profile any more.");
  if (found.person.joined) throw new ProtocolError("already_joined", "This invite was used.");
  found.person.joined = true;
  found.person.name = account.name;
  found.person.age = account.age;
  const h = found.household;
  if (!h.example) h.display_name = realDisplayName(h.people);
  h.verified = h.people.every((p) => p.joined && p.verified);
  log(state, h, personId, "person", `${account.name} joined the account.`, now);
  return h;
}

// Delete account: the person goes, with what they wrote; the profile carries on with whoever
// is signed in (its listings go off, since the profile changed), or goes when nobody is left.
export function removePerson(state: State, personId: string, now: Date): void {
  const found = findPerson(state, personId);
  if (!found) return;
  const h = found.household;
  h.people = h.people.filter((p) => p.id !== personId);
  state.mandates = state.mandates.filter((m) => m.person_id !== personId);
  state.activity = state.activity.filter((a) => a.person_id !== personId);
  if (state.messages) state.messages = state.messages.filter((m) => m.person_id !== personId);
  if (!h.people.some((p) => p.joined)) {
    const gone = new Set(h.people.map((p) => p.id));
    state.households = state.households.filter((x) => x.id !== h.id);
    state.listings = state.listings.filter((l) => l.household_id !== h.id);
    state.likes = state.likes.filter(
      (k) => k.from_household_id !== h.id && k.to_household_id !== h.id,
    );
    const convs = new Set(
      (state.conversations ?? [])
        .filter((c) => c.household_a === h.id || c.household_b === h.id)
        .map((c) => c.id),
    );
    if (state.conversations)
      state.conversations = state.conversations.filter((c) => !convs.has(c.id));
    if (state.messages)
      state.messages = state.messages.filter((m) => !convs.has(m.conversation_id));
    state.mandates = state.mandates.filter((m) => !gone.has(m.person_id));
    state.activity = state.activity.filter((a) => a.household_id !== h.id);
    return;
  }
  for (const l of state.listings) if (l.household_id === h.id) l.status = "off";
  h.kind = h.people.length === 1 ? "single" : h.people.length === 2 ? "couple" : "group";
  if (!h.example) h.display_name = realDisplayName(h.people);
  h.verified = h.people.every((p) => p.joined && p.verified);
  log(state, h, undefined, "person", "Someone left the account. Your listings are off.", now);
}

export type ProfileInput = GenderFields & {
  about?: string | undefined;
  home_base?: string | undefined;
};

// A person changes their own "I am", and the profile's own words: about and home base.
export function updateProfile(ctx: Ctx, door: Door, input: ProfileInput): Person {
  requirePerson(door, "change a profile");
  const state = ctx.store.load();
  const now = nowOf(ctx);
  const { person, household } = mine(state, ctx);
  if (hasGender(input)) person.genders = gendersOf(input);
  if (input.about !== undefined) {
    const about = input.about.trim();
    if (about.length > 600)
      throw new ProtocolError("bad_input", 'Keep "about you" under 600 characters.');
    household.about = about;
  }
  if (input.home_base !== undefined) {
    const base = input.home_base.trim().slice(0, 60);
    if (base) household.home_base = base;
    else delete household.home_base;
  }
  log(state, household, person.id, door, `${person.name} changed the account.`, now);
  ctx.store.save(state);
  return person;
}

export type PartnerInput = GenderFields & {
  person_id: string;
  name?: string | undefined;
  age?: number | null | undefined;
};

// Whoever runs the account fills in the partners who have no login of their own.
export function updatePartner(ctx: Ctx, door: Door, input: PartnerInput): Person {
  requirePerson(door, "change a profile");
  const state = ctx.store.load();
  const now = nowOf(ctx);
  const { person: me, household } = mine(state, ctx);
  const p = household.people.find((x) => x.id === input.person_id);
  if (!p) throw new ProtocolError("not_found", "There is no such person on your account.");
  if (p.joined && p.id !== me.id) {
    throw new ProtocolError(
      "has_login",
      `${p.name} has a login of their own and changes this themselves.`,
    );
  }
  if (input.name !== undefined && p.id !== me.id) {
    const name = input.name.trim().slice(0, 40);
    if (!name) throw new ProtocolError("bad_input", "Every partner needs a name.");
    p.name = name;
  }
  if (input.age !== undefined && p.id !== me.id) p.age = partnerAge(input.age);
  if (hasGender(input)) p.genders = gendersOf(input);
  if (!household.example) household.display_name = realDisplayName(household.people);
  log(state, household, me.id, door, `${me.name} changed the account.`, now);
  ctx.store.save(state);
  return p;
}

// ---------------------------------------------------------------------------------------------
// listings

export const OPEN_TO_ALL: OpenTo[] = [...new Set([...SINGLE_OPEN_ALL, ...HOUSEHOLD_OPEN_ALL])];

export type ListingInput = {
  meet: Meet[];
  couple_mix?: CoupleMix[] | undefined;
  open_to: OpenTo[];
  where: Place[];
  city?: string | undefined;
  radius_km?: number | undefined;
  other_vr?: string | undefined;
  game?: string | undefined;
  headline: string;
  note?: string | undefined;
  boundaries?: string[] | undefined;
  when?: ListingWhen | undefined;
};

function validateWhen(w: ListingWhen | undefined, now: Date): ListingWhen {
  if (!w || w.kind === "open") return { kind: "open" };
  if (w.kind === "now") {
    const until = new Date(w.until);
    if (Number.isNaN(until.getTime()) || until.getTime() <= now.getTime()) {
      throw new ProtocolError("bad_input", "when.until must be a time in the future.");
    }
    return { kind: "now", until: until.toISOString() };
  }
  if (w.kind === "window") {
    const from = new Date(w.from);
    const to = new Date(w.to);
    if (
      Number.isNaN(from.getTime()) ||
      Number.isNaN(to.getTime()) ||
      to.getTime() <= from.getTime()
    ) {
      throw new ProtocolError("bad_input", "A window needs a start and a later end (ISO dates).");
    }
    if (to.getTime() <= now.getTime())
      throw new ProtocolError("bad_input", "The window has already ended.");
    return { kind: "window", from: from.toISOString(), to: to.toISOString() };
  }
  throw new ProtocolError("bad_input", 'when.kind must be "open", "window" or "now".');
}

// The "open to" choices that make sense for this profile and this "who to meet".
// `offered` is the instance's list (State.choices); every value when absent.
export function openToChoices(
  kind: HouseholdKind,
  meet: Meet[],
  offered?: readonly OpenTo[],
): OpenTo[] {
  const base = openToBase(kind, meet);
  return offered ? base.filter((o) => offered.includes(o)) : base;
}

function openToBase(kind: HouseholdKind, meet: Meet[]): OpenTo[] {
  if (kind === "single") {
    return SINGLE_OPEN_ALL.filter(
      (o) =>
        (o !== "meet_couple" || meet.includes("couples")) &&
        (o !== "group_fun" || meet.includes("groups")),
    );
  }
  const singles = meet.some((m) => m !== "couples" && m !== "groups");
  return HOUSEHOLD_OPEN_ALL.filter((o) => o !== "invite_single" || singles);
}

type ListingFields = Omit<
  Listing,
  "id" | "household_id" | "status" | "posted_via" | "created_at" | "last_confirmed_at"
>;

function meetList(v: unknown): Meet[] {
  const bad = () =>
    new ProtocolError("bad_input", `meet needs at least one of ${MEET_ALL.join(", ")}.`);
  if (!Array.isArray(v) || v.length === 0) throw bad();
  const out: Meet[] = [];
  for (const e of v) {
    const m = normMeet(e);
    if (m === null) throw bad();
    if (!out.includes(m)) out.push(m);
  }
  return out;
}

// `kept` is what the profile already holds: a save may keep those values even when no longer offered.
function validateListing(
  input: ListingInput,
  household: Household,
  now: Date,
  offered?: readonly OpenTo[],
  kept: OpenTo[] = [],
): ListingFields {
  const list = <T>(v: unknown, all: T[], name: string): T[] => {
    if (!Array.isArray(v) || v.length === 0 || !v.every((x) => all.includes(x as T))) {
      throw new ProtocolError("bad_input", `${name} needs at least one of ${all.join(", ")}.`);
    }
    return [...new Set(v as T[])];
  };
  const meet = meetList(input.meet);
  const allowed = openToChoices(household.kind, meet, offered);
  const base = openToBase(household.kind, meet);
  const permitted = [...allowed, ...kept.filter((o) => base.includes(o) && !allowed.includes(o))];
  if (
    !Array.isArray(input.open_to) ||
    input.open_to.length === 0 ||
    !input.open_to.every((o) => permitted.includes(o))
  ) {
    throw new ProtocolError(
      "bad_input",
      `open_to needs a list made only of ${allowed.join(", ")} (for a ${household.kind} profile meeting ${meet.join(", ")}).`,
    );
  }
  const where = list(input.where, PLACES, "where");
  const headline = (input.headline ?? "").trim();
  if (headline.length < 3) throw new ProtocolError("bad_input", "Give your profile a headline.");
  if (headline.length > 80)
    throw new ProtocolError("bad_input", "Keep the headline under 80 characters.");
  const note = (input.note ?? "").trim();
  if (note.length > 400)
    throw new ProtocolError("bad_input", "Keep the few lines under 400 characters.");
  const boundaries = (input.boundaries ?? [])
    .map((b) => String(b).trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 12);
  const clash = ownBoundaryClash(boundaries);
  if (clash) throw new ProtocolError("bad_input", clash);
  const out: ListingFields = {
    meet,
    open_to: [...new Set(input.open_to)],
    where,
    headline,
    note,
    boundaries,
    when: validateWhen(input.when, now),
  };
  if (meet.includes("couples") && input.couple_mix?.length) {
    out.couple_mix = list(input.couple_mix, COUPLE_MIXES, "couple_mix");
  }
  if (where.includes("in_person")) {
    const city = input.city?.trim().slice(0, 80);
    if (!city) throw new ProtocolError("bad_input", "Meeting in person needs a city.");
    out.city = city;
    if (input.radius_km !== undefined && Number.isFinite(input.radius_km))
      out.radius_km = Math.max(1, Math.min(500, Math.round(input.radius_km)));
  }
  if (where.includes("other_vr")) {
    const v = input.other_vr?.trim().slice(0, 80);
    if (!v) throw new ProtocolError("bad_input", "Name the other VR world.");
    out.other_vr = v;
  }
  if (where.includes("game")) {
    const v = input.game?.trim().slice(0, 100);
    if (!v) throw new ProtocolError("bad_input", "Say which game, and which server or world.");
    out.game = v;
  }
  return out;
}

export function createListing(ctx: Ctx, door: Door, input: ListingInput): Listing {
  const state = ctx.store.load();
  const now = nowOf(ctx);
  requireMay(state, ctx, door, "post_listings", "turn on listings");
  const { person, household } = mine(state, ctx);
  if (profileOf(state, household.id)) {
    throw new ProtocolError(
      "has_profile",
      "Your account already has a profile, and an account has one. Change that one instead of creating another.",
    );
  }
  const fields = validateListing(input, household, now, state.choices?.open_to);
  const listing: Listing = {
    id: uid("li"),
    household_id: household.id,
    ...fields,
    status: "on",
    written_by: person.id,
    posted_via: door,
    created_at: now.toISOString(),
    last_confirmed_at: now.toISOString(),
  };
  state.listings.unshift(listing);
  log(state, household, person.id, door, `Turned on a listing: ${listing.headline}.`, now);
  ctx.store.save(state);
  return listing;
}

export function editListing(ctx: Ctx, door: Door, listingId: string, input: ListingInput): Listing {
  const state = ctx.store.load();
  const now = nowOf(ctx);
  requireMay(state, ctx, door, "post_listings", "change listings");
  const { person, household } = mine(state, ctx);
  const listing = ownListing(state, household, listingId);
  for (const k of ["couple_mix", "city", "radius_km", "other_vr", "game"] as const)
    delete listing[k];
  Object.assign(
    listing,
    validateListing(input, household, now, state.choices?.open_to, listing.open_to),
  );
  listing.written_by = person.id;
  listing.posted_via = door;
  listing.last_confirmed_at = now.toISOString();
  log(
    state,
    household,
    person.id,
    door,
    `${person.name} changed a listing: ${listing.headline}.`,
    now,
  );
  ctx.store.save(state);
  return listing;
}

export function removeListing(ctx: Ctx, door: Door, listingId: string): Listing {
  const state = ctx.store.load();
  requireMay(state, ctx, door, "post_listings", "turn off listings");
  const { person, household } = mine(state, ctx);
  const listing = ownListing(state, household, listingId);
  listing.status = "off";
  log(state, household, person.id, door, `Turned off a listing: ${listing.headline}.`, nowOf(ctx));
  ctx.store.save(state);
  return listing;
}

export function turnBackOn(ctx: Ctx, door: Door, listingId: string): Listing {
  const state = ctx.store.load();
  const now = nowOf(ctx);
  requireMay(state, ctx, door, "post_listings", "turn on listings");
  const { person, household } = mine(state, ctx);
  const listing = ownListing(state, household, listingId);
  listing.status = "on";
  listing.last_confirmed_at = now.toISOString();
  log(state, household, person.id, door, `Turned a listing back on: ${listing.headline}.`, now);
  ctx.store.save(state);
  return listing;
}

function ownListing(state: State, h: Household, listingId: string): Listing {
  const listing = state.listings.find((l) => l.id === listingId && l.household_id === h.id);
  if (!listing)
    throw new ProtocolError("not_found", `There is no listing ${listingId} on your account.`);
  if (listing.retired) {
    throw new ProtocolError(
      "retired",
      "An account has one profile now, and this older one was put away. Change your profile instead.",
    );
  }
  return listing;
}

export function openToText(list: OpenTo[]): string {
  return joinList(list.map((o) => openToLabel(o).toLowerCase()));
}

// ---------------------------------------------------------------------------------------------
// likes

/** Whether profile `to` has ever said no to a like from profile `from`. A like the sender withdrew is not a no. */
export function declinedBefore(likes: Like[], from: string, to: string): boolean {
  return likes.some(
    (k) => k.from_household_id === from && k.to_household_id === to && k.status === "declined",
  );
}

export function sendLike(
  ctx: Ctx,
  door: Door,
  input: { listing_id: string; reason: string; kind?: LikeKind },
): Like {
  const state = settle(ctx);
  const now = nowOf(ctx);
  requireMay(state, ctx, door, "send_likes", "send likes");
  const reason = validateReason(input.reason);
  const { person, household: from } = mine(state, ctx);
  const listing = state.listings.find((l) => l.id === input.listing_id);
  const to = listing ? state.households.find((h) => h.id === listing.household_id) : undefined;
  // gone or turned off, the answer is the same: a member never learns why a listing is not there for them
  if (!listing || !to)
    throw new ProtocolError("listing_not_live", "That listing is not on the browse.");
  if (to.id === from.id)
    throw new ProtocolError("own_listing", "You cannot like on your own listing.");
  // The same rule the database enforces: nobody is behind a made-up profile (a fictional sample,
  // or a scripted example of the keyless demo), so it receives no like and holds no chat.
  if (to.sample || to.example) throw new ProtocolError("sample_profile", FICTIONAL_SAMPLE_REFUSAL);
  if (!isLive(listing, now)) {
    throw new ProtocolError("listing_not_live", "That listing is not on the browse.");
  }
  // liking shows the liking profile to the other side, so it needs a listing of its own
  const ownListings = liveListingsOf(state, from, now);
  if (ownListings.length === 0) {
    throw new ProtocolError(
      "no_listing",
      "Turn on a listing of your own first: liking shows you to the other side.",
    );
  }
  const fit = fitsViewer(listing, to, from, ownListings, state.choices?.open_to);
  if (!fit.fits)
    throw new ProtocolError("does_not_fit", `This listing does not fit you: ${fit.reason}`);
  const kind = chooseKind(
    input.kind,
    likeKinds(listing, to, from, ownListings, state.choices?.open_to),
  );
  const dup = state.likes.find(
    (k) =>
      k.listing_id === listing.id &&
      k.from_household_id === from.id &&
      (k.status === "waiting" || k.status === "matched"),
  );
  if (dup) throw new ProtocolError("already_liked", "Your profile already liked on this listing.");
  // a no is final: once a profile declined a like from this one, no listing of it can be liked again
  if (declinedBefore(state.likes, from.id, to.id))
    throw new ProtocolError("declined_before", DECLINED_BEFORE_REFUSAL);
  const mandate = mandateOf(state, person.id);
  if (likesLeft(state.likes, mandate, from.id, now) <= 0) {
    throw new ProtocolError("daily_limit", dailyLimitRefusal(mandate.likes_per_day));
  }

  // The like is the sending profile's yes. The profile it goes to answers it once.
  const like: Like = {
    id: uid("kn"),
    listing_id: listing.id,
    from_household_id: from.id,
    to_household_id: to.id,
    reason,
    sent_via: door,
    sent_by: person.id,
    created_at: now.toISOString(),
    status: "waiting",
    kind,
  };
  state.likes.unshift(like);
  // example profiles answer a few seconds later, so a lone tester still sees a door open
  if (to.example) {
    state.script[like.id] = { answer: DECLINERS.has(to.id) ? "no" : "yes", after_ms: 2500 };
  }
  log(state, from, person.id, door, `${person.name} liked on ${to.display_name}'s listing.`, now);
  if (!to.example) log(state, to, undefined, door, `${from.display_name} liked.`, now);
  ctx.store.save(state);
  return like;
}

const KIND_DOES_NOT_FIT: Record<LikeKind, string> = {
  friends:
    "A friends like does not fit here: both profiles need to be open to friendship (a couple or group: friendship or social). You can send a date like.",
  date: "A date like does not fit here: both profiles need to share something other than friendship in what they are open to. You can send a friends like.",
};

// The kind a like is sent as: the one asked for when it fits, else a date when a date fits.
function chooseKind(asked: LikeKind | undefined, fitting: LikeKind[]): LikeKind {
  if (asked !== undefined && asked !== "date" && asked !== "friends")
    throw new ProtocolError("bad_input", 'kind must be "date" or "friends".');
  if (asked && !fitting.includes(asked))
    throw new ProtocolError("kind_does_not_fit", KIND_DOES_NOT_FIT[asked]);
  return asked ?? (fitting.includes("date") ? "date" : "friends");
}

// The profile a like was sent to answers it, once. Any of its people may, and so may an
// assistant whose person allowed "answer likes". A yes opens the door and a chat.
export function answerLike(
  ctx: Ctx,
  door: Door,
  input: { like_id: string; answer: "yes" | "no" | "yes_as_friends" },
): Like {
  const state = settle(ctx);
  const now = nowOf(ctx);
  requireMay(state, ctx, door, "answer_likes", "answer likes");
  if (input.answer !== "yes" && input.answer !== "no" && input.answer !== "yes_as_friends") {
    throw new ProtocolError("bad_input", 'answer must be "yes", "no" or "yes_as_friends".');
  }
  if (input.answer !== "no") requireMay(state, ctx, door, "say_yes", "say yes to a like");
  const { person, household } = mine(state, ctx);
  const like = state.likes.find((k) => k.id === input.like_id);
  if (!like || (like.to_household_id !== household.id && like.from_household_id !== household.id)) {
    throw new ProtocolError("not_found", `There is no like ${input.like_id}.`);
  }
  if (like.to_household_id !== household.id) {
    throw new ProtocolError(
      "theirs_to_answer",
      "The profile you liked on answers this one. You will see it here as soon as they do.",
    );
  }
  if (input.answer !== "no") {
    const from = state.households.find((h) => h.id === like.from_household_id);
    if (from?.sample || from?.example)
      throw new ProtocolError("sample_profile", FICTIONAL_SAMPLE_REFUSAL);
  }
  if (like.status !== "waiting") {
    throw new ProtocolError(
      "not_waiting",
      `This like is already ${like.status.replace("_", " ")}.`,
    );
  }
  if (input.answer === "yes_as_friends") {
    if (likeKindOf(like) === "friends")
      throw new ProtocolError("bad_input", "A friends like is answered yes or no.");
    const liked = state.listings.find((l) => l.id === like.listing_id);
    if (!liked || !openToFriends(liked, household, state.choices?.open_to))
      throw new ProtocolError(
        "not_open_to_friends",
        "Yes, as friends needs your profile to be open to friendship (a couple or group: friendship or social first).",
      );
  }
  like.status = input.answer === "no" ? "declined" : "matched";
  if (input.answer === "yes_as_friends") like.answered_as = "friends";
  like.answered_by = person.id;
  like.answered_via = door;
  like.answered_at = now.toISOString();
  delete state.script[like.id];
  if (like.status === "matched") openConversation(state, like, now);
  const other = householdOf(state, like.from_household_id);
  log(
    state,
    household,
    person.id,
    door,
    input.answer === "no"
      ? `${person.name} said not this time to ${other.display_name}.`
      : `${person.name} said yes${input.answer === "yes_as_friends" ? ", as friends," : ""} to ${other.display_name}. Your chat is open.`,
    now,
  );
  ctx.store.save(state);
  return { ...like, kind: likeKindOf(like) };
}

export function withdrawLike(ctx: Ctx, door: Door, likeId: string): Like {
  const state = settle(ctx);
  requireMay(state, ctx, door, "send_likes", "withdraw likes");
  const { person, household } = mine(state, ctx);
  const like = state.likes.find((k) => k.id === likeId);
  if (!like || like.from_household_id !== household.id) {
    throw new ProtocolError("not_found", "There is no like of yours with that id.");
  }
  if (like.status !== "waiting")
    throw new ProtocolError("not_waiting", "Only a waiting like can be withdrawn.");
  like.status = "withdrawn";
  delete state.script[like.id];
  log(state, household, person.id, door, "Withdrew a like.", nowOf(ctx));
  ctx.store.save(state);
  return { ...like, kind: likeKindOf(like) };
}

// Applies scripted replies of example profiles whose time has come, and saves when anything
// changed. Called before every read, so both doors always see the same, settled state.
export function settle(ctx: Ctx): State {
  const state = ctx.store.load();
  const now = nowOf(ctx);
  let changed = false;
  for (const like of state.likes) {
    const reply = state.script[like.id];
    if (!reply) continue;
    if (like.status !== "waiting") {
      delete state.script[like.id];
      changed = true;
      continue;
    }
    const due = new Date(new Date(like.created_at).getTime() + reply.after_ms);
    if (due.getTime() > now.getTime()) continue;
    like.status = reply.answer === "yes" ? "matched" : "declined";
    like.answered_via = "person";
    like.answered_at = due.toISOString();
    delete state.script[like.id];
    if (like.status === "matched") openConversation(state, like, due, true);
    changed = true;
  }
  if (changed) ctx.store.save(state);
  return state;
}

// ---------------------------------------------------------------------------------------------
// chat: one conversation per pair of profiles, opened by the door

export const EXAMPLE_HELLO = (name: string) =>
  `Hello from ${name}! We are one of ${appName()}'s example profiles, made up so Browse is never empty, so nobody will write back here. When a real profile says yes to you, you talk with them right here, just like this.`;

// `scripted`: an example profile said yes by script, so it says hello and that it is fictional.
function openConversation(state: State, like: Like, at: Date, scripted = false): Conversation {
  const [a, b] = [like.from_household_id, like.to_household_id].sort() as [string, string];
  state.conversations ??= [];
  state.messages ??= [];
  let c = state.conversations.find((x) => x.household_a === a && x.household_b === b);
  if (!c) {
    c = {
      id: uid("cv"),
      household_a: a,
      household_b: b,
      like_id: like.id,
      created_at: at.toISOString(),
      read: { [like.to_household_id]: at.toISOString() },
    };
    state.conversations.push(c);
  } else delete c.closed;
  c.kind = matchKindOf(like);
  // The chat starts with the message the like carried, from the one who liked, dated at the like.
  // Once per like, however often the pair meets again.
  const sender = like.sent_by ? findPerson(state, like.sent_by) : null;
  if ((!like.sent_by || sender) && !state.messages.some((m) => m.like_id === like.id)) {
    state.messages.push({
      id: uid("msg"),
      seq: nextSeq(state),
      conversation_id: c.id,
      household_id: like.from_household_id,
      ...(like.sent_by ? { person_id: like.sent_by } : {}),
      via: like.sent_via,
      text: like.reason,
      at: like.created_at,
      like_id: like.id,
    });
  }
  const to = state.households.find((h) => h.id === like.to_household_id);
  if (scripted && to?.example) {
    state.messages.push({
      id: uid("msg"),
      seq: nextSeq(state),
      conversation_id: c.id,
      household_id: to.id,
      via: "person",
      text: EXAMPLE_HELLO(to.display_name),
      at: at.toISOString(),
    });
  }
  return c;
}

function nextSeq(state: State): number {
  return (state.messages ?? []).reduce((n, m) => Math.max(n, m.seq), 0) + 1;
}

function myConversation(state: State, hh: string, id: string): Conversation {
  const c = (state.conversations ?? []).find((x) => x.id === id);
  if (!c || (c.household_a !== hh && c.household_b !== hh)) {
    throw new ProtocolError("not_found", `There is no conversation ${id}.`);
  }
  return c;
}

function messageView(state: State, m: Message, hh: string): MessageView {
  const author =
    (m.person_id ? findPerson(state, m.person_id)?.person.name : undefined) ??
    state.households.find((h) => h.id === m.household_id)?.display_name ??
    "Someone";
  return {
    id: m.id,
    seq: m.seq,
    conversation_id: m.conversation_id,
    household_id: m.household_id,
    mine: m.household_id === hh,
    author,
    ...(m.person_id ? { person_id: m.person_id } : {}),
    via: m.via,
    text: m.text,
    at: m.at,
    ...(m.like_id ? { like_id: m.like_id } : {}),
  };
}

function conversationView(state: State, c: Conversation, hh: string): ConversationView {
  const o = householdOf(state, c.household_a === hh ? c.household_b : c.household_a);
  const msgs = (state.messages ?? []).filter((m) => m.conversation_id === c.id);
  const last = msgs.reduce<Message | undefined>((x, m) => (!x || m.seq > x.seq ? m : x), undefined);
  const readAt = c.read?.[hh] ?? "";
  return {
    id: c.id,
    ...(c.like_id ? { like_id: c.like_id } : {}),
    created_at: c.created_at,
    closed: Boolean(c.closed),
    kind: c.kind ?? "date",
    other: {
      id: o.id,
      display_name: o.display_name,
      kind: o.kind,
      picture: o.picture,
      picture_kind: o.picture_kind,
      ...(o.example ? { example: true } : {}),
    },
    ...(last ? { last_message: messageView(state, last, hh) } : {}),
    // the message a like carried is never unread: one side wrote it, the other read it to say yes
    unread: msgs.filter((m) => m.household_id !== hh && !m.like_id && m.at > readAt).length,
  };
}

export function listConversations(ctx: Ctx, door: Door): ConversationView[] {
  const state = settle(ctx);
  requireMay(state, ctx, door, "chat", "read and write messages");
  const { household } = mine(state, ctx);
  const lastAt = (v: ConversationView) => v.last_message?.at ?? v.created_at;
  return (state.conversations ?? [])
    .filter((c) => c.household_a === household.id || c.household_b === household.id)
    .map((c) => conversationView(state, c, household.id))
    .sort((a, b) => lastAt(b).localeCompare(lastAt(a)));
}

export function readMessages(
  ctx: Ctx,
  door: Door,
  input: { conversation_id: string; before?: string; after?: string; limit?: number },
): { conversation: ConversationView; messages: MessageView[] } {
  const state = settle(ctx);
  requireMay(state, ctx, door, "chat", "read and write messages");
  const { household } = mine(state, ctx);
  const c = myConversation(state, household.id, input.conversation_id);
  const all = (state.messages ?? [])
    .filter((m) => m.conversation_id === c.id)
    .sort((a, b) => a.seq - b.seq);
  const seqOf = (id: string | undefined) => all.find((m) => m.id === id)?.seq;
  const before = seqOf(input.before);
  const after = seqOf(input.after);
  const limit = Math.min(Math.max(Math.floor(input.limit ?? 50), 1), 200);
  const within = all.filter(
    (m) => (before === undefined || m.seq < before) && (after === undefined || m.seq > after),
  );
  // after a cursor (polling): the oldest ones after it, so nothing is skipped; else the newest
  const picked = after !== undefined ? within.slice(0, limit) : within.slice(-limit);
  return {
    conversation: conversationView(state, c, household.id),
    messages: picked.map((m) => messageView(state, m, household.id)),
  };
}

export function sendMessage(
  ctx: Ctx,
  door: Door,
  input: { conversation_id: string; text: string },
): MessageView {
  const state = settle(ctx);
  const now = nowOf(ctx);
  requireMay(state, ctx, door, "chat", "read and write messages");
  const { person, household } = mine(state, ctx);
  const c = myConversation(state, household.id, input.conversation_id);
  if (c.closed) throw new ProtocolError("closed", "This conversation is closed.");
  const other = state.households.find(
    (h) => h.id === (c.household_a === household.id ? c.household_b : c.household_a),
  );
  if (other?.sample || other?.example)
    throw new ProtocolError("sample_profile", FICTIONAL_SAMPLE_REFUSAL);
  const text = cleanMessage(input.text);
  const sent = (state.messages ?? []).filter((m) => m.household_id === household.id && !m.like_id);
  const within = (ms: number) =>
    sent.filter((m) => now.getTime() - new Date(m.at).getTime() < ms).length;
  if (within(60_000) >= MESSAGES_PER_MINUTE) {
    throw new ProtocolError(
      "slow_down",
      "That is a lot of messages in a minute. Wait a moment, then send again.",
    );
  }
  if (within(24 * 3600_000) >= MESSAGES_PER_DAY) {
    throw new ProtocolError(
      "daily_limit",
      `Your account has sent ${MESSAGES_PER_DAY} messages today, the most for one day. Try again tomorrow.`,
    );
  }
  const m: Message = {
    id: uid("msg"),
    seq: nextSeq(state),
    conversation_id: c.id,
    household_id: household.id,
    person_id: person.id,
    via: door,
    text,
    at: now.toISOString(),
  };
  state.messages = [...(state.messages ?? []), m];
  // writing in the app means the chat is open; an assistant's message marks nothing read
  if (door === "person") c.read = { ...(c.read ?? {}), [household.id]: now.toISOString() };
  household.last_active = now.toISOString();
  ctx.store.save(state);
  return messageView(state, m, household.id);
}

// ---------------------------------------------------------------------------------------------
// only a person can do these, and only for themselves

export function setMandate(
  ctx: Ctx,
  door: Door,
  patch: { may?: Partial<Mandate["may"]>; likes_per_day?: number },
): Mandate {
  requirePerson(door, "change what the assistant may do");
  const state = ctx.store.load();
  const { person, household } = mine(state, ctx);
  let m = state.mandates.find((x) => x.person_id === person.id);
  if (!m) {
    m = mandateOf(state, person.id);
    state.mandates.push(m);
  }
  if (patch.may) m.may = { ...m.may, ...patch.may };
  if (patch.likes_per_day !== undefined) {
    m.likes_per_day = Math.max(0, Math.min(50, Math.round(patch.likes_per_day)));
  }
  log(
    state,
    household,
    person.id,
    door,
    `${person.name} changed what their assistant may do.`,
    nowOf(ctx),
  );
  ctx.store.save(state);
  return m;
}

export function verifyPerson(ctx: Ctx, door: Door): Household {
  requirePerson(door, "verify identity");
  const state = ctx.store.load();
  const { person, household } = mine(state, ctx);
  person.verified = true;
  household.verified = household.people.every((p) => p.joined && p.verified);
  log(state, household, person.id, door, `${person.name} verified (demo).`, nowOf(ctx));
  ctx.store.save(state);
  return household;
}

export { nameOf };
