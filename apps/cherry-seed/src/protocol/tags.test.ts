import { describe, expect, it } from "vitest";
import {
  CUSTOM_TAG_MAX_LENGTH,
  POPULAR_TAGS,
  TAG_CATEGORIES,
  TAGS,
  customTagLengthValid,
  inCommon,
  personTags,
  portableInterests,
  splitPortableInterests,
  tagById,
  tagByLabel,
  tagCount,
  validatePublicTags,
  type TagSelection,
} from "./tags";

const person = (id: string, tags: Partial<TagSelection> = {}) => ({ id, name: id, ...tags });

describe("tag catalogue", () => {
  it("uses unique stable IDs and labels, with a symmetric relation between known tags", () => {
    expect(new Set(TAGS.map((tag) => tag.id)).size).toBe(TAGS.length);
    expect(new Set(TAGS.map((tag) => tag.label.toLowerCase())).size).toBe(TAGS.length);
    for (const tag of TAGS) {
      expect(tag.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(TAG_CATEGORIES.find((category) => category.id === tag.category)?.intimate).toBe(
        tag.intimate,
      );
      expect(new Set(tag.matches).size).toBe(tag.matches.length);
      for (const match of tag.matches) {
        expect(tagById(match)?.matches).toContain(tag.id);
        expect(tagById(match)?.intimate).toBe(tag.intimate);
      }
    }
    expect(new Set(POPULAR_TAGS).size).toBe(16);
    expect(POPULAR_TAGS.every((id) => tagById(id)?.intimate === false)).toBe(true);
  });

  it("uses the catalogue label for an exact custom entry regardless of case", () => {
    expect(tagByLabel("  CHESS ")).toMatchObject({ id: "chess", label: "Chess" });
    expect(tagByLabel("cafe")).toBeUndefined();
    expect(tagByLabel("Cafés")?.id).toBe("cafes");
  });

  it("counts public interests and own words together with independent category limits", () => {
    const selection = {
      tags: ["cats", "chess", "quality-time", "gifts"],
      interests: ["Bouldering"],
    };
    expect(tagCount(selection, "interests")).toBe(3);
    expect(tagCount(selection, "love-languages")).toBe(2);
    expect(() => validatePublicTags(selection)).not.toThrow();
    expect(() => validatePublicTags({ tags: [...selection.tags, "acts-of-service"] })).toThrow(
      /up to 2/,
    );
    expect(() =>
      validatePublicTags({
        tags: ["introvert", "extrovert", "nerd", "parent", "sober", "ambivert"],
      }),
    ).toThrow(/up to 5/);
    expect(() =>
      validatePublicTags({ interests: Array.from({ length: 11 }, (_, i) => `My tag ${i}`) }),
    ).toThrow(/up to 10/);
  });

  it("rejects duplicate, blank, private and oversized public additions", () => {
    expect(() => validatePublicTags({ tags: ["dominant"] })).toThrow(/public tags/);
    expect(() => validatePublicTags({ tags: ["unknown"] })).toThrow(/public tags/);
    expect(() => validatePublicTags({ tags: ["chess", "chess"] })).toThrow(/only once/);
    expect(() => validatePublicTags({ interests: ["Bouldering", " bouldering "] })).toThrow(
      /only once/,
    );
    expect(() => validatePublicTags({ interests: [" "] })).toThrow(/characters/);
    expect(() => validatePublicTags({ interests: ["Hiking"] })).toThrow(/category/);
    expect(() => validatePublicTags({ interests: [" Dominant "] })).toThrow(/category/);
    expect(() => validatePublicTags({ interests: [" Dominant "] }, ["dominant"])).not.toThrow();
    const overlong = "✨".repeat(CUSTOM_TAG_MAX_LENGTH + 1);
    expect(() => validatePublicTags({ interests: [overlong] })).toThrow(/characters/);
    expect(() => validatePublicTags({ interests: [overlong] }, [overlong])).not.toThrow();
    expect(customTagLengthValid("☀️".repeat(20))).toBe(true);
    expect(customTagLengthValid("😀".repeat(31))).toBe(false);
  });

  it("round-trips public words as labels and preserves existing own words", () => {
    const input = [" hIkiNg ", "Bouldering", "bouldering", "Dominant", "Old spelling"];
    const split = splitPortableInterests(input);
    expect(split).toEqual({
      tags: ["hiking"],
      interests: ["Bouldering", "Dominant", "Old spelling"],
    });
    const selection = { ...split, tags: ["hiking", "submissive"], intimate_tags: ["switch"] };
    expect(portableInterests(selection)).toEqual([
      "Hiking",
      "Bouldering",
      "Dominant",
      "Old spelling",
    ]);
  });
});

describe("things in common", () => {
  it("combines the same tag and defined compatible styles without guessing about similar interests", () => {
    const a = person("Alex", { tags: ["clubbing", "techno", "hiking", "polyamorous"] });
    const b = person("Sam", { tags: ["clubbing", "electronic", "nature", "solo-poly"] });
    const matches = inCommon([a], [b]);
    expect(matches.map((m) => [m.mine.tag, m.theirs.tag, m.kind])).toEqual([
      ["clubbing", "clubbing", "same"],
      ["polyamorous", "solo-poly", "pair"],
    ]);
  });

  it("handles complementary roles without counting matching dominant roles", () => {
    const a = person("Alex", { intimate_tags: ["dominant"] });
    const b = person("Sam", { intimate_tags: ["dominant", "submissive", "switch"] });
    expect(inCommon([a], [b]).map((m) => [m.mine.tag, m.theirs.tag, m.kind])).toEqual([
      ["dominant", "submissive", "pair"],
      ["dominant", "switch", "pair"],
    ]);
    expect(inCommon([a], [person("Jo", { intimate_tags: ["dominant"] })])).toEqual([]);
    expect(
      inCommon([person("Jo", { intimate_tags: ["switch"] })], [b]).some(
        (m) => m.mine.tag === "switch" && m.theirs.tag === "switch" && m.kind === "same",
      ),
    ).toBe(true);
  });

  it("never highlights an intimate tag absent from the allowed view", () => {
    const a = person("Alex", { tags: ["hiking"], intimate_tags: ["dominant"] });
    const b = person("Sam", { tags: ["hiking", "submissive"] });
    expect(personTags(b).map(({ id }) => id)).toEqual(["hiking"]);
    expect(inCommon([a], [b]).map((match) => match.theirs.tag)).toEqual(["hiking"]);
    const legacy = person("Jo", { interests: ["dominant"] });
    expect(personTags(legacy)[0]).toMatchObject({ label: "dominant", intimate: false });
    expect(inCommon([legacy], [person("Sam", { interests: ["Dominant"] })])).toEqual([]);
  });

  it("compares everyone in a couple while preserving whose words actually match", () => {
    const a = person("Alex", { tags: ["chess"] });
    const b = person("Jo", { tags: ["hiking"] });
    const c = person("Sam", { interests: ["CHESS"], tags: ["techno"] });
    expect(inCommon([a, b], [c])).toEqual([
      {
        mine: { person_id: "Alex", name: "Alex", tag: "chess", label: "Chess" },
        theirs: { person_id: "Sam", name: "Sam", tag: "chess", label: "Chess" },
        kind: "same",
      },
    ]);
  });

  it("matches someone's own words exactly, after listed tags", () => {
    const a = person("Alex", { tags: ["cooking"], interests: [" bOuLdErInG ", "a game"] });
    const b = person("Sam", {
      tags: ["cooking"],
      interests: ["Bouldering", "a similar game"],
    });
    expect(inCommon([a], [b]).map((m) => m.theirs.label)).toEqual(["Cooking", "Bouldering"]);
  });
});

describe("removed tags", () => {
  it("are not offered, and a profile still holding one loads without it", () => {
    expect(tagById("aries")).toBeUndefined();
    expect(tagById("intj")).toBeUndefined();
    expect(personTags({ tags: ["aries", "intj", "chess"] }).map((t) => t.id)).toEqual(["chess"]);
    expect(
      inCommon(
        [person("A", { tags: ["leo", "chess"] })],
        [person("B", { tags: ["leo", "chess"] })],
      ).map((m) => m.theirs.tag),
    ).toEqual(["chess"]);
  });
});
