// What a person picks for "I am", as the form holds it, and how it becomes the words that are stored.
// Listed words are chips; "Another word" opens a field for the person's own word.
import { ANOTHER_WORD, I_AM_WORDS, MAX_GENDERS } from "@/protocol/matching";

// `ownWord` is the one word a person types for "Another word"; `extra` keeps any further own words
// that came in through an assistant, so saving the form does not drop them.
export type GenderDraft = { words: string[]; own: boolean; ownWord: string; extra: string[] };

export const noGenders = (): GenderDraft => ({ words: [], own: false, ownWord: "", extra: [] });

export function draftFromGenders(genders: string[] | undefined): GenderDraft {
  const list = genders ?? [];
  const own = list.filter((g) => !I_AM_WORDS.includes(g));
  return {
    words: list.filter((g) => I_AM_WORDS.includes(g)),
    own: own.length > 0,
    ownWord: own[0] ?? "",
    extra: own.slice(1),
  };
}

/** The words to store: the listed words ticked, then the person's own word (or words). */
export function gendersFromDraft(d: GenderDraft): string[] {
  const own = d.own ? [d.ownWord.trim(), ...d.extra].filter(Boolean) : [];
  return [...I_AM_WORDS.filter((w) => d.words.includes(w)), ...own];
}

/** A plain sentence when the draft cannot be saved, else null. */
export function genderDraftError(d: GenderDraft): string | null {
  if (d.own && !d.ownWord.trim()) return "Say the word you use for yourself.";
  const g = gendersFromDraft(d);
  if (g.length === 0) return "Choose at least one word.";
  if (g.length > MAX_GENDERS) return `Choose at most ${MAX_GENDERS} words.`;
  if (g.some((w) => w === ANOTHER_WORD)) return "Say the word you use for yourself.";
  return null;
}
