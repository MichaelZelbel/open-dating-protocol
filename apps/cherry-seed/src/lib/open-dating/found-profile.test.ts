// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/cherishly/client", () => ({ db: vi.fn() }));

import { DRAFT_KEY } from "@/lib/draft";
import type { SpaceConnection } from "./auth";
import {
  claimPerson,
  draftFromFound,
  findProfile,
  otherListing,
  ProfileChanged,
  profileWithAnswers,
  readyAnswers,
  withoutFoundIds,
} from "./found-profile";
import type { RecordValue } from "./space";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const words = (...values: string[]) => values.map((value) => ({ value }));
const kira = {
  memberKey: "kira",
  name: "Kira",
  age: 29,
  genders: words("Woman"),
  boundaries: words("voice on"),
  interests: words("Kite repair"),
  zodiac: "a field only another app knows",
};
const tom = { memberKey: "tom", name: "Tom", age: 31, genders: words("Man"), boundaries: [] };
const profile = (people: RecordValue[] = [kira, tom], more = {}): RecordValue => ({
  $type: "com.opendatingprotocol.profile",
  kind: people.length > 1 ? "couple" : "single",
  displayName: people.map((person) => person["name"]).join(" & "),
  about: "We like long walks.",
  homeBase: "Berlin",
  people,
  images: [{ image: { ref: "kept" }, kind: "photo" }],
  ...more,
});
const listing = (more = {}): RecordValue => ({
  headline: "Hello from us",
  meet: words("Woman", "couples"),
  coupleMix: words("woman-man"),
  openTo: words("soft-swap", "something-from-another-app"),
  where: words("in-person", "vrchat"),
  city: "Berlin",
  radiusKm: 50,
  boundaries: words("talk first"),
  timing: { kind: "open" },
  status: "on",
  createdAt: "2026-12-01T00:00:00.000Z",
  ...more,
});

function account(record: RecordValue | null, listings: RecordValue[] = []) {
  const writes: RecordValue[] = [];
  return {
    writes,
    connection: {
      did: DID,
      space: {
        getProfile: async () => record,
        listRecords: async () => listings.map((value, index) => ({ rkey: String(index), value })),
        putRawRecord: async (_did: string, _collection: string, value: RecordValue) =>
          void writes.push(value),
      },
    } as unknown as SpaceConnection,
  };
}

beforeEach(() => window.localStorage.clear());

describe("the profile found in the member's account", () => {
  it("names its people, or is null when there is none", async () => {
    expect(await findProfile(account(profile()).connection)).toMatchObject({
      name: "Kira & Tom",
      people: [
        { name: "Kira", age: 29 },
        { name: "Tom", age: 31 },
      ],
    });
    expect(await findProfile(account(null).connection)).toBeNull();
  });

  it("is left as it is when it already tells its people apart", async () => {
    const { connection, writes } = account(profile());
    const found = await findProfile(connection);
    expect((await claimPerson(connection, found!, 1, 31)).key).toBe("tom");
    expect(writes).toEqual([]);
  });

  it("gets a lasting mark for each person when it has none, and the member's own age", async () => {
    const { memberKey: _none, ...unmarked } = kira;
    const { connection, writes } = account(profile([unmarked, { ...tom, memberKey: "" }]));
    const found = await findProfile(connection);
    const { key, record } = await claimPerson(connection, found!, 0, 30);
    const people = writes[0]?.["people"] as RecordValue[];
    expect(record["people"]).toEqual(people);
    expect(people[0]).toEqual({ ...unmarked, memberKey: key, age: 30 });
    expect(new Set(people.map((person) => person["memberKey"])).size).toBe(2);
    expect(writes[0]).toMatchObject({ about: "We like long walks.", images: profile()["images"] });
  });

  it("is shown again when it changed since the member looked at it", async () => {
    const { connection } = account(profile([tom, kira]));
    const found = { ...(await findProfile(connection))!, record: profile() };
    await expect(claimPerson(connection, found, 0, 29)).rejects.toThrow(ProfileChanged);
  });

  it("brings the newest wishes the member gave another app", async () => {
    const { connection } = account(profile(), [
      listing({ headline: "Old", createdAt: "2026-01-01T00:00:00.000Z" }),
      listing(),
      listing({ headline: "Off", createdAt: "2026-12-20T00:00:00.000Z", status: "off" }),
    ]);
    expect(await otherListing(connection)).toMatchObject({ headline: "Hello from us" });
    expect(await otherListing(account(profile()).connection)).toBeNull();
  });
});

describe("what this app asks for a new profile", () => {
  it("is all taken from a complete profile, in this app's own words", () => {
    expect(readyAnswers(profile(), listing(), "kira")).toEqual({
      keep_profile: true,
      household: {
        kind: "couple",
        me: { genders: ["Woman"] },
        partners: [{ name: "Tom", genders: ["Man"], age: 31 }],
        about: "We like long walks.",
        home_base: "Berlin",
      },
      listing: {
        meet: ["Woman", "couples"],
        couple_mix: ["woman_man"],
        open_to: ["soft_swap"],
        where: ["in_person", "vrchat"],
        city: "Berlin",
        radius_km: 50,
        headline: "Hello from us",
        note: "",
        boundaries: ["talk first"],
        when: { kind: "open" },
      },
    });
  });

  it.each([
    ["no wishes in another app", profile(), null],
    ["wishes this app has no word for", profile(), listing({ openTo: words("stargazing") })],
    ["a name with a space at its end", profile([kira, { ...tom, name: "Tom " }]), listing()],
  ])("is asked in the profile questions with %s", (_name, record, wishes) => {
    expect(readyAnswers(record, wishes, "kira")).toBeNull();
  });

  it("then starts with everything the profile says", () => {
    draftFromFound(profile(), null, "kira", "login-one");
    const { draft } = JSON.parse(window.localStorage.getItem(DRAFT_KEY) ?? "{}");
    expect(draft).toMatchObject({
      kind: "couple",
      about: "We like long walks.",
      home_base: "Berlin",
      me: { name: "Kira", genders: { words: ["Woman"] }, interests: ["Kite repair"] },
      partners: [{ id: "member:tom", name: "Tom", age: "31" }],
      meet: [],
    });
  });
});

describe("answers given in the profile questions", () => {
  const me = { person_id: "p_me", name: "Kira from the login", age: 29 };
  const household = {
    kind: "group" as const,
    me: { genders: ["Woman"] },
    partners: [
      { id: "member:tom", name: "Tommy", genders: ["Man"], age: 32 },
      { name: "Lin", genders: ["Non-binary"], age: 40, interests: ["Chess"] },
    ],
    about: "Three of us now.",
    home_base: "",
  };

  it("change the profile in the account, and keep who is who and what other apps wrote", () => {
    const record = profileWithAnswers(profile(), household, me, "kira");
    const people = record["people"] as RecordValue[];
    expect(record).toMatchObject({
      kind: "group",
      displayName: "Kira & Tommy & Lin",
      about: "Three of us now.",
      images: profile()["images"],
    });
    expect(record).not.toHaveProperty("homeBase");
    expect(people[0]).toMatchObject({
      memberKey: "kira",
      name: "Kira",
      zodiac: "a field only another app knows",
      interests: words("Kite repair"),
    });
    expect(people[1]).toMatchObject({ memberKey: "tom", name: "Tommy", age: 32 });
    expect(people[2]).toMatchObject({ name: "Lin", age: 40, interests: words("Chess") });
    expect(people[2]?.["memberKey"]).toMatch(/^c-/);
  });

  it("reach the database without the marks, which mean nothing there", () => {
    expect(withoutFoundIds(household).partners).toEqual([
      { name: "Tommy", genders: ["Man"], age: 32 },
      household.partners[1],
    ]);
    const known = { ...household, partners: [{ id: "p_known", name: "Tom" }] };
    expect(withoutFoundIds(known).partners).toEqual([{ id: "p_known", name: "Tom" }]);
  });
});
