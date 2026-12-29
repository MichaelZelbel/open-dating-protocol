import {
  CUSTOM_TAG_MAX_LENGTH,
  TAG_CATEGORIES,
  TAG_LIMITS,
  customTagLengthValid,
  tagByLabel,
  tagCount,
  type Tag,
  type TagSelection,
} from "@/protocol/tags";

// Words a person types into the profile form themselves: an interest, a boundary. The "Add" button
// and "Save my profile" ask the same functions, so a word that is typed but not added is saved with
// the rest, and one that cannot be added says why instead of disappearing.

export type PublicTags = Pick<TagSelection, "tags" | "interests">;

/** The list with the word in it, or the sentence that says why not. */
export type Added<T> =
  | { ok: true; value: T }
  /** `already`: it is in the list, so nothing is lost when it is not added again */
  | { ok: false; notice: string; already?: true };

const sameWord = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const publicCategories = TAG_CATEGORIES.filter((category) => !category.intimate);

export function withTag(value: PublicTags, tag: Tag): Added<PublicTags> {
  const category = publicCategories.find((entry) => entry.id === tag.category);
  if (!category) return { ok: false, notice: "" };
  if (value.tags.includes(tag.id))
    return { ok: false, already: true, notice: `${tag.label} is already selected.` };
  const cap = TAG_LIMITS[category.bucket];
  if (cap != null && tagCount({ ...value, intimate_tags: [] }, category.bucket) >= cap)
    return {
      ok: false,
      notice: `You can choose ${cap} in ${category.bucket === "interests" ? "interests" : category.label}. Remove one to add another.`,
    };
  return { ok: true, value: { ...value, tags: [...value.tags, tag.id] } };
}

export function withOwnInterest(
  value: PublicTags,
  text: string,
  privateTagsAvailable: boolean,
): Added<PublicTags> {
  const label = text.trim();
  if (!label) return { ok: true, value };
  const known = tagByLabel(label);
  if (known?.intimate)
    return {
      ok: false,
      notice: privateTagsAvailable
        ? "Choose that tag under Your intimate tags, where you control who can see it."
        : "You can add that tag in My profile after signing in, with its own sharing choices.",
    };
  if (known) return withTag(value, known);
  if (!customTagLengthValid(label))
    return {
      ok: false,
      notice: `Keep your own tags short, up to ${CUSTOM_TAG_MAX_LENGTH} characters.`,
    };
  if (value.interests.some((part) => sameWord(part, label)))
    return { ok: false, already: true, notice: "You already added that interest." };
  if (tagCount({ ...value, intimate_tags: [] }, "interests") >= TAG_LIMITS.interests)
    return {
      ok: false,
      notice: `You can choose ${TAG_LIMITS.interests} interests. Remove one to add another.`,
    };
  return { ok: true, value: { ...value, interests: [...value.interests, label] } };
}

// What a profile holds at most (validateListing in src/protocol/ops.ts cuts the rest off).
export const BOUNDARY_MAX_LENGTH = 60;
export const BOUNDARY_LIMIT = 12;

export function withBoundary(boundaries: string[], text: string): Added<string[]> {
  const word = text.trim();
  if (!word) return { ok: true, value: boundaries };
  if (boundaries.some((b) => sameWord(b, word)))
    return { ok: false, already: true, notice: "You already added that boundary." };
  if (word.length > BOUNDARY_MAX_LENGTH)
    return {
      ok: false,
      notice: `Keep a boundary short, up to ${BOUNDARY_MAX_LENGTH} characters.`,
    };
  if (boundaries.length >= BOUNDARY_LIMIT)
    return {
      ok: false,
      notice: `You can have ${BOUNDARY_LIMIT} boundaries. Remove one to add another.`,
    };
  return { ok: true, value: [...boundaries, word] };
}
