import { assertEquals } from "jsr:@std/assert@1";
import { MEET_ALL, MEET_PEOPLE, normalizeMeet } from "./listing.ts";

// The exact words `listings_meet_check` allows (db/migrations/0038_also_words.sql). The projector
// may only ever store these, and at most 24 of them: translating must never widen the database's
// validation, so every test below ends up inside this list.
const DATABASE_WORDS = [
  "Woman", "Man", "Trans woman (MTF)", "Trans man (FTM)", "Non-binary", "Genderqueer",
  "Genderfluid", "Agender", "Bigender", "Two-spirit", "Femboy", "Tomboy", "Demigirl", "Demiboy",
  "Questioning", "Catgender", "Xenogender", "Furry", "Robot", "Drone", "Cyborg", "Another word",
  "couples", "groups",
];

Deno.test("Cherishly's own words are exactly the database's, and the cap is 24", () => {
  assertEquals(MEET_ALL, DATABASE_WORDS);
  assertEquals(MEET_ALL.length, 24);
});

Deno.test("the protocol's 'anyone' becomes every word for a person, and no more", () => {
  const meet = normalizeMeet(["anyone"]);
  assertEquals(meet, MEET_PEOPLE);
  assertEquals(meet.length, 22);
  assertEquals(meet.includes("couples"), false);
  assertEquals(meet.includes("groups"), false);
  // Sample 10's listing: the one entry the database refused before this translation existed.
  assertEquals(meet.every((word) => DATABASE_WORDS.includes(word)), true);
});

Deno.test("'anyone' with couples and groups still fits the database's 24 words", () => {
  const meet = normalizeMeet(["anyone", "couple", "group"]);
  assertEquals(meet, DATABASE_WORDS);
  assertEquals(meet.length, 24);
});

Deno.test("the protocol's spellings are read as the one word Cherishly stores", () => {
  assertEquals(normalizeMeet(["women", "men", "nonbinary"]), ["Woman", "Man", "Non-binary"]);
  assertEquals(normalizeMeet(["trans woman", "trans man"]),
    ["Trans woman (MTF)", "Trans man (FTM)"]);
  assertEquals(normalizeMeet(["WOMAN", " man ", "Another Word"]),
    ["Woman", "Man", "Another word"]);
  assertEquals(normalizeMeet(["couple", "group"]), ["couples", "groups"]);
  // An alias stays one word: "women" never opens out into every woman-ish word.
  assertEquals(normalizeMeet(["women"]), ["Woman"]);
});

Deno.test("a word the database does not hold is dropped, never stored", () => {
  assertEquals(normalizeMeet(["Woman", "everyone", "", "  ", "Klingon"]), ["Woman"]);
  assertEquals(normalizeMeet(["Woman", "anyone", "woman", "Anyone"]), MEET_PEOPLE);
});

// Empty is how the projector learns a listing names no audience it can store: it hides that
// profile (`inactivate_odp_profile`) instead of writing a row the database would refuse.
Deno.test("a listing with no word Cherishly knows normalizes to nothing", () => {
  assertEquals(normalizeMeet([]), []);
  assertEquals(normalizeMeet(["everyone", "robots"]), []);
});
