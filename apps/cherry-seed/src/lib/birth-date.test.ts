import { beforeEach, describe, expect, it } from "vitest";
import { ageOn, minorRemembered, readBirthDate, rememberMinor } from "./birth-date";

const TODAY = new Date(2026, 11, 9); // 9 December 2026, local time

describe("reading a date of birth", () => {
  it("gives the date and the age", () => {
    expect(readBirthDate("14", "3", "1996", TODAY)).toEqual({
      ok: true,
      iso: "1996-03-14",
      age: 30,
    });
    expect(readBirthDate(" 9 ", "12", "2008", TODAY)).toEqual({
      ok: true,
      iso: "2008-12-09",
      age: 18,
    });
  });

  it("counts the birthday itself, and the day before is still the year before", () => {
    expect(ageOn(2008, 12, 9, TODAY)).toBe(18);
    expect(ageOn(2008, 12, 10, TODAY)).toBe(17);
    expect(readBirthDate("10", "12", "2008", TODAY)).toMatchObject({ ok: false, minor: true });
  });

  it("refuses under 18 with the plain sentence, marked as a minor", () => {
    expect(readBirthDate("1", "1", "2012", TODAY)).toEqual({
      ok: false,
      problem: "Sorry, Cherishly is only for adults.",
      minor: true,
    });
  });

  it("asks for a missing part and names a date that cannot be", () => {
    expect(readBirthDate("", "3", "1996", TODAY)).toEqual({
      ok: false,
      problem: "Enter your date of birth.",
    });
    for (const [d, m, y] of [
      ["30", "2", "1996"],
      ["29", "2", "2001"],
      ["31", "4", "1990"],
      ["1", "13", "1990"],
      ["0", "1", "1990"],
      ["1", "1", "96"],
      ["10", "12", "2026"],
      ["1", "1", "1900"],
    ])
      expect(readBirthDate(d!, m!, y!, TODAY)).toEqual({
        ok: false,
        problem: "Check your date of birth.",
      });
    expect(readBirthDate("29", "2", "2000", TODAY)).toMatchObject({ ok: true, iso: "2000-02-29" });
  });
});

describe("remembering a minor in this browser", () => {
  beforeEach(() => localStorage.clear());

  it("lasts a day and then is forgotten", () => {
    const now = Date.UTC(2026, 11, 9, 12);
    expect(minorRemembered(now)).toBe(false);
    rememberMinor(now);
    expect(minorRemembered(now + 23 * 3600_000)).toBe(true);
    expect(minorRemembered(now + 25 * 3600_000)).toBe(false);
    expect(localStorage.getItem("cherishly-adults-only")).toBeNull();
  });

  it("keeps no date, only when the form may come back", () => {
    rememberMinor(1000);
    expect(JSON.parse(localStorage.getItem("cherishly-adults-only")!)).toEqual({
      until: 1000 + 24 * 3600_000,
    });
  });
});
