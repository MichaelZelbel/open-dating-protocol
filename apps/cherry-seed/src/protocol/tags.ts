export const TAG_LIMITS = {
  interests: 10,
  "who-i-am": 5,
  "love-languages": 2,
  "relationship-style": 2,
  "intimate-roles": null,
  "intimate-kinks": 10,
} as const;

type TagBucket = keyof typeof TAG_LIMITS;

export const TAG_CATEGORIES = [
  { id: "going-out", label: "Going out", bucket: "interests", intimate: false },
  { id: "at-home", label: "At home", bucket: "interests", intimate: false },
  { id: "creative", label: "Creative", bucket: "interests", intimate: false },
  { id: "mind", label: "Mind", bucket: "interests", intimate: false },
  { id: "outdoors-and-travel", label: "Outdoors and travel", bucket: "interests", intimate: false },
  { id: "sports-and-fitness", label: "Sports and fitness", bucket: "interests", intimate: false },
  { id: "food-and-drink", label: "Food and drink", bucket: "interests", intimate: false },
  {
    id: "games-and-virtual-worlds",
    label: "Games and virtual worlds",
    bucket: "interests",
    intimate: false,
  },
  { id: "music", label: "Music", bucket: "interests", intimate: false },
  { id: "who-i-am", label: "Who I am", bucket: "who-i-am", intimate: false },
  { id: "love-languages", label: "Love languages", bucket: "love-languages", intimate: false },
  {
    id: "relationship-style",
    label: "Relationship style",
    bucket: "relationship-style",
    intimate: false,
  },
  { id: "intimate-roles", label: "Roles", bucket: "intimate-roles", intimate: true },
  { id: "intimate-kinks", label: "Kinks", bucket: "intimate-kinks", intimate: true },
] as const;

export type TagCategory = (typeof TAG_CATEGORIES)[number]["id"];

export type Tag = {
  id: string;
  label: string;
  category: TagCategory;
  matches: readonly string[];
  intimate: boolean;
};

// Keep ids fixed when rewording the labels. Labels are carried as human-readable terms in ODP.
const LABELS: Record<TagCategory, ReadonlyArray<readonly [string, string]>> = {
  "going-out": [
    ["clubbing", "Clubbing"],
    ["concerts", "Concerts"],
    ["festivals", "Festivals"],
    ["dancing", "Dancing"],
    ["karaoke", "Karaoke"],
    ["bars-and-pubs", "Bars and pubs"],
    ["cafes", "Cafés"],
    ["theater", "Theater"],
    ["museums", "Museums"],
    ["stand-up-comedy", "Stand-up comedy"],
    ["board-games", "Board games"],
    ["escape-rooms", "Escape rooms"],
    ["pub-quiz", "Pub quiz"],
  ],
  "at-home": [
    ["cooking", "Cooking"],
    ["baking", "Baking"],
    ["movies", "Movies"],
    ["series", "Series"],
    ["anime", "Anime"],
    ["reading", "Reading"],
    ["podcasts", "Podcasts"],
    ["gardening", "Gardening"],
    ["diy", "DIY"],
    ["crafts", "Crafts"],
    ["cuddling-on-the-couch", "Cuddling on the couch"],
    ["dogs", "Dogs"],
    ["cats", "Cats"],
    ["other-pets", "Other pets"],
  ],
  creative: [
    ["art", "Art"],
    ["drawing", "Drawing"],
    ["painting", "Painting"],
    ["photography", "Photography"],
    ["videography", "Videography"],
    ["writing", "Writing"],
    ["poetry", "Poetry"],
    ["making-music", "Making music"],
    ["singing", "Singing"],
    ["fashion", "Fashion"],
    ["cosplay", "Cosplay"],
    ["3d-modeling", "3D modeling"],
    ["content-creation", "Content creation"],
  ],
  mind: [
    ["philosophy", "Philosophy"],
    ["psychology", "Psychology"],
    ["science", "Science"],
    ["history", "History"],
    ["politics", "Politics"],
    ["languages", "Languages"],
    ["spirituality", "Spirituality"],
    ["meditation", "Meditation"],
    ["astronomy", "Astronomy"],
    ["true-crime", "True crime"],
    ["technology", "Technology"],
    ["programming", "Programming"],
    ["ai", "AI"],
    ["chess", "Chess"],
  ],
  "outdoors-and-travel": [
    ["travel", "Travel"],
    ["hiking", "Hiking"],
    ["camping", "Camping"],
    ["nature", "Nature"],
    ["road-trips", "Road trips"],
    ["beach", "Beach"],
    ["mountains", "Mountains"],
    ["backpacking", "Backpacking"],
  ],
  "sports-and-fitness": [
    ["fitness", "Fitness"],
    ["running", "Running"],
    ["yoga", "Yoga"],
    ["cycling", "Cycling"],
    ["swimming", "Swimming"],
    ["climbing", "Climbing"],
    ["martial-arts", "Martial arts"],
    ["football", "Football (soccer)"],
    ["tennis", "Tennis"],
    ["skiing", "Skiing"],
    ["snowboarding", "Snowboarding"],
    ["watching-sports", "Watching sports"],
  ],
  "food-and-drink": [
    ["restaurants", "Restaurants"],
    ["street-food", "Street food"],
    ["wine", "Wine"],
    ["craft-beer", "Craft beer"],
    ["coffee", "Coffee"],
    ["tea", "Tea"],
    ["sweets", "Sweets"],
    ["vegetarian", "Vegetarian"],
    ["vegan", "Vegan"],
  ],
  "games-and-virtual-worlds": [
    ["video-games", "Video games"],
    ["cozy-games", "Cozy games"],
    ["strategy-games", "Strategy games"],
    ["shooters", "Shooters"],
    ["rpgs", "RPGs"],
    ["mmos", "MMOs"],
    ["retro-games", "Retro games"],
    ["tabletop-rpgs", "Tabletop RPGs (D&D)"],
    ["roleplaying", "Roleplaying"],
    ["vr", "VR"],
    ["vrchat", "VRChat"],
    ["resonite", "Resonite"],
    ["second-life", "Second Life"],
    ["streaming", "Streaming"],
    ["esports", "Esports"],
  ],
  music: [
    ["pop", "Pop"],
    ["rock", "Rock"],
    ["metal", "Metal"],
    ["punk", "Punk"],
    ["indie", "Indie"],
    ["hip-hop", "Hip hop"],
    ["r-and-b", "R&B"],
    ["electronic", "Electronic"],
    ["techno", "Techno"],
    ["house", "House"],
    ["jazz", "Jazz"],
    ["classical", "Classical"],
    ["k-pop", "K-pop"],
    ["j-pop", "J-pop"],
    ["latin", "Latin"],
    ["country", "Country"],
  ],
  "who-i-am": [
    ["introvert", "Introvert"],
    ["extrovert", "Extrovert"],
    ["ambivert", "Ambivert"],
    ["night-owl", "Night owl"],
    ["early-bird", "Early bird"],
    ["homebody", "Homebody"],
    ["adventurer", "Adventurer"],
    ["nerd", "Nerd"],
    ["neurodivergent", "Neurodivergent"],
    ["deaf-or-hard-of-hearing", "Deaf or hard of hearing"],
    ["sign-language", "Sign language"],
    ["lgbtq-plus", "LGBTQ+"],
    ["parent", "Parent"],
    ["sober", "Sober"],
    ["non-smoker", "Non-smoker"],
    ["420-friendly", "420-friendly"],
    ["dad-jokes", "Dad jokes"],
  ],
  "love-languages": [
    ["words-of-affirmation", "Words of affirmation"],
    ["quality-time", "Quality time"],
    ["physical-touch", "Physical touch"],
    ["acts-of-service", "Acts of service"],
    ["gifts", "Gifts"],
  ],
  "relationship-style": [
    ["monogamous", "Monogamous"],
    ["open-relationship", "Open relationship"],
    ["polyamorous", "Polyamorous"],
    ["solo-poly", "Solo poly"],
    ["relationship-anarchy", "Relationship anarchy"],
    ["swinging", "Swinging"],
    ["exploring-non-monogamy", "Exploring non-monogamy"],
  ],
  "intimate-roles": [
    ["dominant", "Dominant"],
    ["submissive", "Submissive"],
    ["switch", "Switch"],
    ["top", "Top"],
    ["bottom", "Bottom"],
    ["versatile", "Versatile"],
  ],
  "intimate-kinks": [
    ["owner", "Owner"],
    ["pet", "Pet"],
    ["master-mistress", "Master/Mistress"],
    ["slave", "Slave"],
    ["caregiver", "Caregiver (Daddy/Mommy)"],
    ["little", "Little"],
    ["rigger", "Rigger"],
    ["rope-bunny", "Rope bunny"],
    ["sadist", "Sadist"],
    ["masochist", "Masochist"],
    ["brat-tamer", "Brat tamer"],
    ["brat", "Brat"],
    ["primal-hunter", "Primal hunter"],
    ["primal-prey", "Primal prey"],
    ["voyeur", "Voyeur"],
    ["exhibitionist", "Exhibitionist"],
    ["experimentalist", "Experimentalist"],
    ["vanilla", "Vanilla"],
    ["sensual-and-slow", "Sensual and slow"],
    ["tantra", "Tantra"],
    ["roleplay", "Roleplay"],
  ],
};

const COMPLEMENTARY = [
  ["dominant", "submissive"],
  ["dominant", "switch"],
  ["submissive", "switch"],
  ["top", "bottom"],
  ["top", "versatile"],
  ["bottom", "versatile"],
  ["owner", "pet"],
  ["master-mistress", "slave"],
  ["caregiver", "little"],
  ["rigger", "rope-bunny"],
  ["sadist", "masochist"],
  ["brat-tamer", "brat"],
  ["primal-hunter", "primal-prey"],
  ["voyeur", "exhibitionist"],
] as const;

const COMPATIBLE = [
  ["polyamorous", "solo-poly"],
  ["polyamorous", "relationship-anarchy"],
  ["polyamorous", "open-relationship"],
  ["solo-poly", "relationship-anarchy"],
  ["open-relationship", "swinging"],
  ...LABELS["relationship-style"]
    .filter(([id]) => id !== "monogamous" && id !== "exploring-non-monogamy")
    .map(([id]) => [id, "exploring-non-monogamy"] as const),
] as const;

const NO_SELF_MATCH = new Set<string>(COMPLEMENTARY.flat());
NO_SELF_MATCH.delete("switch");
NO_SELF_MATCH.delete("versatile");
const MATCH_PAIRS = [...COMPLEMENTARY, ...COMPATIBLE];

export const TAGS: readonly Tag[] = TAG_CATEGORIES.flatMap(({ id: category, intimate }) =>
  LABELS[category].map(([id, label]) => ({
    id,
    label,
    category,
    intimate,
    matches: [
      ...(NO_SELF_MATCH.has(id) ? [] : [id]),
      ...MATCH_PAIRS.flatMap(([a, b]) => (a === id ? [b] : b === id ? [a] : [])),
    ],
  })),
);

export const POPULAR_TAGS = [
  "hiking",
  "travel",
  "dogs",
  "movies",
  "cooking",
  "reading",
  "coffee",
  "board-games",
  "video-games",
  "chess",
  "photography",
  "concerts",
  "dancing",
  "fitness",
  "techno",
  "vrchat",
] as const;

export type TagSelection = { tags: string[]; interests: string[]; intimate_tags: string[] };
export const EMPTY_TAG_SELECTION: TagSelection = { tags: [], interests: [], intimate_tags: [] };
export const CUSTOM_TAG_MAX_LENGTH = 40;
export const CUSTOM_TAG_MAX_BYTES = 120;

export function customTagLengthValid(word: string): boolean {
  const trimmed = word.trim();
  return (
    Boolean(trimmed) &&
    [...trimmed].length <= CUSTOM_TAG_MAX_LENGTH &&
    new TextEncoder().encode(trimmed).length <= CUSTOM_TAG_MAX_BYTES
  );
}

type PublicTagSelection = Partial<Pick<TagSelection, "tags" | "interests">>;

const normalizedWord = (word: string): string => word.trim().toLowerCase();
const byId = new Map(TAGS.map((tag) => [tag.id, tag]));
const byLabel = new Map(TAGS.map((tag) => [normalizedWord(tag.label), tag]));
const categoryById = new Map(TAG_CATEGORIES.map((category) => [category.id, category]));

export function tagById(id: string): Tag | undefined {
  return byId.get(id);
}

export function tagByLabel(label: string): Tag | undefined {
  return byLabel.get(normalizedWord(label));
}

export function tagCount(selection: Partial<TagSelection>, bucket: TagBucket): number {
  const ids = bucket.startsWith("intimate-") ? selection.intimate_tags : selection.tags;
  const listed = (ids ?? []).filter((id) => {
    const tag = tagById(id);
    return tag && categoryById.get(tag.category)?.bucket === bucket;
  });
  return listed.length + (bucket === "interests" ? (selection.interests?.length ?? 0) : 0);
}

/** Public writes use IDs for listed interests. Legacy own words may be carried through intact. */
export function validatePublicTags(
  selection: PublicTagSelection,
  previousInterests: readonly string[] = [],
): void {
  const { tags = [], interests = [] } = selection;
  if (tags.some((id) => tagById(id)?.intimate !== false))
    throw new Error("Choose public tags from the catalogue.");
  if (
    new Set(tags).size !== tags.length ||
    new Set(interests.map(normalizedWord)).size !== interests.length
  )
    throw new Error("Choose each tag only once.");
  const previous = new Set(previousInterests.map(normalizedWord));
  for (const word of interests) {
    const trimmed = word.trim();
    const listed = tagByLabel(trimmed);
    const retained = previous.has(normalizedWord(trimmed));
    if (!trimmed || (!retained && !customTagLengthValid(trimmed)))
      throw new Error(`Keep your own tags between 1 and ${CUSTOM_TAG_MAX_LENGTH} characters.`);
    if (listed && (!listed.intimate || !retained))
      throw new Error("Choose listed tags in their category.");
  }
  for (const bucket of ["interests", "who-i-am", "love-languages", "relationship-style"] as const) {
    const limit = TAG_LIMITS[bucket];
    if (tagCount(selection, bucket) > limit) {
      const label = TAG_CATEGORIES.find((item) => item.id === bucket)?.label ?? "Interests";
      throw new Error(`Choose up to ${limit} for ${label}.`);
    }
  }
}

/** Read human-readable portable terms without silently assigning a private tag. */
export function splitPortableInterests(
  values: readonly string[],
): Pick<TagSelection, "tags" | "interests"> {
  const tags: string[] = [];
  const interests: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const word = normalizedWord(value);
    if (!word || seen.has(word)) continue;
    seen.add(word);
    const tag = tagByLabel(value);
    if (tag && !tag.intimate) tags.push(tag.id);
    else interests.push(value);
  }
  return { tags, interests };
}

/** Write only the existing public terms field. No private settings or IDs reach the Space. */
export function portableInterests(selection: PublicTagSelection): string[] {
  const labels = (selection.tags ?? []).flatMap((id) => {
    const tag = tagById(id);
    return tag && !tag.intimate ? [tag.label] : [];
  });
  const seen = new Set<string>();
  return [...labels, ...(selection.interests ?? [])].filter((value) => {
    const word = normalizedWord(value);
    if (!word || seen.has(word)) return false;
    seen.add(word);
    return true;
  });
}

type DisplayTag = {
  id: string;
  label: string;
  category: TagCategory | "own-words";
  intimate: boolean;
};

type TagPerson = Partial<TagSelection> & { id: string; name: string };

const displayCategories = TAG_CATEGORIES.map(({ id }) => id).flatMap((id) =>
  id === "intimate-roles" ? ["own-words", id] : [id],
);

/** `intimate_tags` must already be filtered by the server for the current viewer. */
export function personTags(person: Partial<TagSelection>): DisplayTag[] {
  const publicTags = splitPortableInterests(person.interests ?? []);
  const tagIds = new Set([...(person.tags ?? []), ...publicTags.tags]);
  const intimateIds = new Set(person.intimate_tags ?? []);
  const visible: DisplayTag[] = TAGS.filter(({ id, intimate }) =>
    intimate ? intimateIds.has(id) : tagIds.has(id),
  );
  for (const word of publicTags.interests) {
    visible.push({
      id: `own:${normalizedWord(word)}`,
      label: word.trim(),
      category: "own-words",
      intimate: false,
    });
  }
  return visible.sort(
    (a, b) => displayCategories.indexOf(a.category) - displayCategories.indexOf(b.category),
  );
}

type TagMatchEnd = { person_id: string; name: string; tag: string; label: string };
export type TagMatch = { mine: TagMatchEnd; theirs: TagMatchEnd; kind: "same" | "pair" };

/** Compare only fields supplied by the server. Keep each match attached to both people. */
export function inCommon(viewer: readonly TagPerson[], other: readonly TagPerson[]): TagMatch[] {
  const items = (people: readonly TagPerson[]) =>
    people.flatMap((person) =>
      personTags(person)
        // An already public own word can stay on a legacy profile. It cannot configure a role.
        .filter((tag) => tag.category !== "own-words" || !tagByLabel(tag.label)?.intimate)
        .map((tag) => ({ person, tag })),
    );
  const mine = new Map<string, { person: TagPerson; tag: DisplayTag }[]>();
  for (const item of items(viewer)) {
    const same = mine.get(item.tag.id);
    if (same) same.push(item);
    else mine.set(item.tag.id, [item]);
  }
  const endpoint = (person: TagPerson, tag: DisplayTag): TagMatchEnd => ({
    person_id: person.id,
    name: person.name,
    tag: tag.id,
    label: tag.label,
  });
  const matches = items(other).flatMap(({ person, tag }) => {
    const compatible = tagById(tag.id)?.matches ?? [tag.id];
    return compatible
      .flatMap((id) => mine.get(id) ?? [])
      .map((candidate): TagMatch => ({
        theirs: endpoint(person, tag),
        mine: endpoint(candidate.person, candidate.tag),
        kind: tag.id === candidate.tag.id ? "same" : "pair",
      }));
  });
  return matches.sort((a, b) => {
    const categoryOf = (tag: string) => tagById(tag)?.category ?? "own-words";
    return (
      displayCategories.indexOf(categoryOf(a.theirs.tag)) -
      displayCategories.indexOf(categoryOf(b.theirs.tag))
    );
  });
}
