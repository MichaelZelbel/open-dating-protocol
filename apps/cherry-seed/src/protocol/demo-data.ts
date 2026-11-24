// Stand-in for Cherishly's example content: Cherry Seed ships no example profiles. The exports
// below keep every importer compiling and give an empty street.
import type { State } from "./types";

export const DEMO_HOUSEHOLD_ID = "hh_demo";
export const DEMO_PERSON_ID = "p_demo";

export function createDemoState(_now: Date): State {
  return {
    version: 2,
    households: [],
    lights: [],
    knocks: [],
    mandates: [],
    activity: [],
    script: {},
    conversations: [],
    messages: [],
  };
}

export function createStreetState(now: Date): State {
  return createDemoState(now);
}
