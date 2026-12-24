// Who an owner-held listing says it wants to meet, in the words Cherishly stores.
//
// The protocol's vocabulary is wider than Cherishly's: a listing may say "anyone", the singulars
// "couple" and "group", or the old group words, in any case. `listings.meet` stores the exact 24
// words of SPEC.md §11 and the database's `listings_meet_check` holds it to them. So the projector
// translates here and the database keeps its exact list: a word that is none of them is dropped,
// never stored, and a listing left with no audience at all is treated as unreadable rather than
// half-written.
//
// The words are repeated here rather than imported from `src/protocol/matching.ts` because this
// function is deployed on its own as a Deno Edge function, like `member-mapping.ts` beside it.
// They must stay the same words as the check constraint in `db/migrations/0038_also_words.sql`.

// Every listed word: the Gender group, then the Also group (Furry, Robot, Drone, Cyborg).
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
  "Xenogender",
  "Furry",
  "Robot",
  "Drone",
  "Cyborg",
];

export const ANOTHER_WORD = "Another word";

/** What "anyone" selects: every word for a person, not couples and not groups (SPEC.md §11). */
export const MEET_PEOPLE = [...GENDER_WORDS, ANOTHER_WORD];

/** Every word `listings.meet` may hold. The database checks the same list. */
export const MEET_ALL = [...MEET_PEOPLE, "couples", "groups"];

// Spellings the protocol allows for a word Cherishly stores differently. The old group names stay
// one word each ("women" is Woman, never every woman-ish word): no alias widens an audience.
const ALIASES: Record<string, string> = {
  women: "Woman",
  men: "Man",
  "trans woman": "Trans woman (MTF)",
  "trans women": "Trans woman (MTF)",
  "trans man": "Trans man (FTM)",
  "trans men": "Trans man (FTM)",
  nonbinary: "Non-binary",
  "non binary": "Non-binary",
  couple: "couples",
  couples: "couples",
  group: "groups",
  groups: "groups",
};

/** One entry of a listing's "meet" as Cherishly stores it, or null when it is none of the words. */
function storedWord(entry: string): string | null {
  const low = entry.trim().toLowerCase();
  if (!low) return null;
  if (low === ANOTHER_WORD.toLowerCase()) return ANOTHER_WORD;
  return GENDER_WORDS.find((word) => word.toLowerCase() === low) ?? ALIASES[low] ?? null;
}

/**
 * A listing's audience in the words `listings.meet` holds: "anyone" opened out to every word for a
 * person, aliases resolved, unknown words dropped, each word once. Empty means the listing names
 * no audience Cherishly can store, and the caller hides it instead of projecting it.
 */
export function normalizeMeet(source: string[]): string[] {
  const stored = new Set<string>();
  for (const entry of source) {
    if (entry.trim().toLowerCase() === "anyone") {
      for (const word of MEET_PEOPLE) stored.add(word);
      continue;
    }
    const word = storedWord(entry);
    if (word) stored.add(word);
  }
  return MEET_ALL.filter((word) => stored.has(word));
}
