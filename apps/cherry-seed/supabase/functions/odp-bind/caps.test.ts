import { assertEquals } from "jsr:@std/assert@1";
import {
  capTerms,
  capText,
  charCount,
  householdText,
  LIMITS,
  listingFields,
  personFields,
  newPersonName,
  personName,
  personUpdate,
} from "./caps.ts";
import { remoteProjection } from "./index.ts";
import { ownerSpaceUri } from "../_shared/owner-spaces.ts";

const terms = (count: number, length = 10) =>
  Array.from({ length: count }, (_, i) => ({ value: `${i}`.padEnd(length, "x") }));
const MEGABYTE = "a".repeat(1024 * 1024);

const person = {
  name: "Ana",
  memberKey: "ana",
  age: 30,
  genders: terms(20, 500),
  pronouns: MEGABYTE,
  orientation: MEGABYTE,
  interests: terms(500, 500),
  boundaries: terms(500, 500),
};
const listing = {
  $type: "com.opendatingprotocol.listing",
  status: "on",
  timing: { kind: "open" },
  createdBy: "https://cherishly.love",
  meet: [{ value: "anyone" }],
  coupleMix: terms(100, 500),
  openTo: [{ value: "talk-flirt" }, ...terms(100, 500)],
  where: [{ value: "vrchat" }],
  city: MEGABYTE,
  otherVr: MEGABYTE,
  game: MEGABYTE,
  headline: `   ${MEGABYTE}`,
  note: MEGABYTE,
  boundaries: terms(500, 500),
  radiusKm: 1e9,
};

Deno.test("a person's words are cut to Cherishly's sizes, lists included", () => {
  const kept = personFields(person);
  assertEquals(kept.interests.length, LIMITS.interests);
  assertEquals(kept.boundaries.length, LIMITS.boundaries);
  assertEquals(kept.genders.length, LIMITS.genders);
  for (const word of [...kept.interests, ...kept.boundaries, ...kept.genders])
    assertEquals(word.length <= LIMITS.term, true);
  assertEquals(kept.pronouns?.length, LIMITS.pronouns);
  assertEquals(kept.orientation?.length, LIMITS.orientation);
  assertEquals(kept.age, 30);
  assertEquals(personFields({ ...person, age: 30.5 }).age, 0);
  assertEquals(personFields({ ...person, age: 17 }).age, 0);
});

Deno.test("a 1 MB about text and home base are kept at their limits", () => {
  assertEquals(householdText({ about: MEGABYTE, homeBase: MEGABYTE }), {
    about: "a".repeat(LIMITS.about),
    home_base: "a".repeat(LIMITS.homeBase),
  });
  assertEquals(householdText({}), { about: "", home_base: null });
});

Deno.test("a listing's words are cut to Cherishly's sizes", () => {
  const kept = listingFields(listing);
  assertEquals(kept.city?.length, LIMITS.place);
  assertEquals(kept.other_vr?.length, LIMITS.place);
  assertEquals(kept.game?.length, LIMITS.place);
  assertEquals(kept.headline, "a".repeat(LIMITS.headline));
  assertEquals(kept.note.length, LIMITS.note);
  assertEquals(kept.boundaries.length, LIMITS.boundaries);
  assertEquals(kept.radius_km, null);
  // long made-up choices are dropped, Cherishly's own words kept, and the list is short
  assertEquals(kept.open_to[0], "talk_flirt");
  assertEquals(kept.open_to.length <= LIMITS.choices, true);
  assertEquals(kept.couple_mix, []);
  assertEquals(kept.places, ["vrchat"]);
  assertEquals(kept.meet.includes("Woman"), true);
  assertEquals(listingFields({ ...listing, radiusKm: 25 }).radius_km, 25);
});

Deno.test("terms skip what is not a word and read a huge list only as far as they keep", () => {
  assertEquals(capTerms([{ value: "" }, null, { value: 3 }, { value: "kept" }, "bare"], 5), [
    "kept",
  ]);
  assertEquals(capTerms("not a list", 5), []);
  const huge = terms(100_000);
  assertEquals(capTerms(huge, 3), ["0xxxxxxxxx", "1xxxxxxxxx", "2xxxxxxxxx"]);
});

Deno.test("a peer home's profile is cut to the same sizes as a member's own Space", async () => {
  const did = "did:plc:abcdefghijklmnopqrstuvwx";
  const space = ownerSpaceUri(did);
  const projection = await remoteProjection(
    did,
    space,
    [
      {
        rkey: "self",
        value: {
          $type: "com.opendatingprotocol.profile",
          kind: "single",
          displayName: "Ana",
          about: MEGABYTE,
          homeBase: MEGABYTE,
          people: [person],
        },
      },
    ],
    [
      {
        rkey: "2222222222222",
        value: { ...listing, profile: `${space}/${did}/com.opendatingprotocol.profile/self` },
      },
    ],
  );
  const household = projection?.household as Record<string, unknown>;
  const people = projection?.people as Record<string, unknown>[];
  assertEquals(household.about, "a".repeat(LIMITS.about));
  assertEquals(household.home_base, "a".repeat(LIMITS.homeBase));
  assertEquals(people[0], { name: "Ana", memberKey: "ana", ...personFields(person) });
  assertEquals(projection?.listing, listingFields(listing));
});

// Postgres refuses JSON holding half of a character (a lone surrogate), so a cut that lands inside
// an emoji makes the whole write fail, and the feed stops at that record.
const EMOJI = "\u{1F600}";
const whole = (text: string) =>
  !/[\uD800-\uDFFF]/.test(text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""));

Deno.test("an 80-character text ending in an emoji stays whole at limit 80", () => {
  const text = "a".repeat(79) + EMOJI;
  // 81 UTF-16 units, 80 characters as Postgres's char_length counts them
  assertEquals(text.length, 81);
  assertEquals(charCount(text), 80);
  assertEquals(capText(text, 80), text);
  assertEquals(listingFields({ ...listing, headline: text }).headline, text);
  assertEquals(capTerms([{ value: text + EMOJI }], 5), [text]);
});

Deno.test("a cut inside an emoji never leaves half of one", () => {
  assertEquals(capText("a".repeat(79) + EMOJI, 79), "a".repeat(79));
  const kept = capText(EMOJI.repeat(500), 41);
  assertEquals(kept, EMOJI.repeat(41));
  assertEquals(whole(kept), true);
  for (const limit of [1, 2, 3, 39, 40, 79, 80])
    assertEquals(whole(capText(`a${EMOJI}b${EMOJI.repeat(100)}`, limit)), true);
  const listed = listingFields({
    ...listing,
    headline: `  ${EMOJI.repeat(200)}`,
    note: EMOJI.repeat(1000),
    city: "b" + EMOJI.repeat(500),
  });
  assertEquals(listed.headline, EMOJI.repeat(LIMITS.headline));
  assertEquals(charCount(listed.note), LIMITS.note);
  assertEquals(whole(listed.note), true);
  assertEquals(charCount(listed.city ?? ""), LIMITS.place);
  assertEquals(whole(listed.city ?? ""), true);
  // JSON.stringify writes no \ud83d escape that Postgres would refuse
  assertEquals(/\\ud[89a-f]/i.test(JSON.stringify(listed)), false);
});

Deno.test("half a character already in a record becomes U+FFFD, never reaches the database", () => {
  assertEquals(capText("ab\uD800cd", 10), "ab\uFFFDcd");
  assertEquals(capText("\uDC00x", 10), "\uFFFDx");
  assertEquals(capText("a".repeat(100) + "\uD83D", 101), "a".repeat(100) + "\uFFFD");
  assertEquals(capText(3, 10), "");
});

Deno.test("a headline must have 3 characters as the database counts them", () => {
  // two characters, three UTF-16 units: the database's check would refuse it
  assertEquals(
    listingFields({ ...listing, headline: `${EMOJI}a` }).headline,
    "Open Dating profile",
  );
  assertEquals(listingFields({ ...listing, headline: `${EMOJI}ab` }).headline, `${EMOJI}ab`);
});

Deno.test("a peer home's names keep a closing emoji at their limits", async () => {
  const did = "did:plc:abcdefghijklmnopqrstuvwx";
  const space = ownerSpaceUri(did);
  const displayName = "d".repeat(LIMITS.displayName - 1) + EMOJI;
  const name = "n".repeat(LIMITS.name - 1) + EMOJI;
  const projection = await remoteProjection(
    did,
    space,
    [
      {
        rkey: "self",
        value: {
          $type: "com.opendatingprotocol.profile",
          kind: "single",
          displayName: displayName + EMOJI,
          people: [{ ...person, name: name + EMOJI }],
        },
      },
    ],
    [
      {
        rkey: "2222222222222",
        value: { ...listing, profile: `${space}/${did}/com.opendatingprotocol.profile/self` },
      },
    ],
  );
  const household = projection?.household as Record<string, unknown>;
  const people = projection?.people as Record<string, unknown>[];
  assertEquals(household.display_name, displayName);
  assertEquals(people[0].name, name);
});

Deno.test("a blank name in a Space record keeps the name Cherishly has", () => {
  // the database refuses an empty name (1 to 40 characters), which would stop the whole refresh
  for (const name of ["", "   ", " \t\n ", undefined, null, 42])
    assertEquals(
      "name" in personUpdate({ ...person, name }),
      false,
      `name ${JSON.stringify(name)}`,
    );
  assertEquals(personName("   "), null);
  // the other fields are still refreshed
  assertEquals(personUpdate({ ...person, name: " " }).age, 30);
  // a name is trimmed, and cut to 40 characters
  assertEquals(personUpdate({ ...person, name: "  Ana  " }).name, "Ana");
  assertEquals(personName(`${"b".repeat(39)} tail`), "b".repeat(39));
  assertEquals(charCount(personName("é".repeat(50)) ?? ""), LIMITS.name);
  assertEquals(personName(`   ${MEGABYTE}`)?.length, LIMITS.name);
});

Deno.test("a new person from a Space record without a name is called Member, never spaces", () => {
  for (const name of ["", "   ", " \t\n ", undefined, null, 42])
    assertEquals(newPersonName(name), "Member", `name ${JSON.stringify(name)}`);
  assertEquals(newPersonName("  Ana  "), "Ana");
});
