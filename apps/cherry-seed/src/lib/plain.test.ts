import { describe, expect, it } from "vitest";
import { plainText } from "./plain";
import { meetText } from "./format";
import { I_AM_WORDS, MEET_PEOPLE, genderText, genderToken } from "@/protocol/matching";

describe("plainText", () => {
  it("turns the protocol's own words into dating-app words", () => {
    expect(plainText("Turned on a listing: Dance world.")).toBe("Created a profile: Dance world.");
    expect(plainText("Sam liked on Alex's listing.")).toBe("Sam liked Alex's profile.");
    expect(plainText("You already have an account. Change it on Your account.")).toBe(
      "You already have an account. Change it in Your account.",
    );
    expect(plainText("That listing is not on the browse.")).toBe("That profile is not in Browse.");
  });
});

describe("gender words", () => {
  it("lists the 21 words, and counts a person's own word as Another word", () => {
    expect(I_AM_WORDS).toHaveLength(21);
    for (const w of I_AM_WORDS) expect(genderToken(w)).toBe(w);
    expect(genderToken("Sparkle")).toBe("Another word");
  });
  it("shows the words a person chose, as written", () => {
    expect(genderText({ genders: ["Trans woman (MTF)"] })).toBe("Trans woman (MTF)");
    expect(genderText({ genders: ["Woman", "Femboy"] })).toBe("Woman and Femboy");
    expect(genderText({ genders: ["Woman", "Drone"] })).toBe("Woman and Drone");
  });
});

describe("who someone wants to meet, in words", () => {
  it("keeps the saved words as written, and Anyone covers every person", () => {
    expect(meetText({ meet: ["Woman", "Drone"] })).toBe("Woman and Drone");
    expect(meetText({ meet: [...MEET_PEOPLE, "couples"] })).toBe("anyone and couples");
    expect(meetText({ meet: ["Robot", "Another word"] })).toBe(
      "Robot and people using their own word",
    );
  });
});
