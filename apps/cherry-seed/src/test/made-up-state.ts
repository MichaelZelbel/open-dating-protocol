import type { State } from "@/protocol/types";

/**
 * A browse with one couple on it, for tests that need somebody to be there. The app's own example profiles
 * (src/protocol/demo-data.ts) are no help for that: a copy of this code base ships none.
 */
export function madeUpState(now: Date): State {
  const day = now.toISOString();
  const person = (id: string, name: string, age: number, gender: string) => ({
    id,
    name,
    age,
    genders: [gender],
    boundaries: ["talk first"],
    interests: ["board games", "baking"],
    joined: true,
    verified: false,
  });
  return {
    version: 2,
    households: [
      {
        id: "hh_sam_alex",
        kind: "couple",
        display_name: "Sam & Alex",
        people: [person("p_sam", "Sam", 33, "Man"), person("p_alex", "Alex", 31, "Woman")],
        home_base: "Graz",
        about: "We cook too much on Sundays.",
        picture: "",
        picture_kind: "none",
        verified: false,
        last_active: day,
      },
    ],
    listings: [
      {
        id: "li_sam_alex",
        household_id: "hh_sam_alex",
        meet: ["Woman"],
        open_to: ["social", "friendship"],
        where: ["vrchat"],
        headline: "Slow evenings",
        note: "We would like to talk first.",
        boundaries: ["talk first"],
        when: { kind: "open" },
        status: "on",
        posted_via: "person",
        created_at: day,
        last_confirmed_at: day,
      },
    ],
    likes: [],
    mandates: [],
    activity: [],
    script: {},
    conversations: [],
    messages: [],
  };
}
