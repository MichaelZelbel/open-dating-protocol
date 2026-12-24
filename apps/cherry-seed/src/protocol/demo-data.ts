// Stand-in for Cherishly's example content: Cherry Seed ships no example profiles. The exports
// below keep every importer compiling and give an empty browse.
import type { State } from "./types";

export const DEMO_HOUSEHOLD_ID = "hh_demo";
export const DEMO_PERSON_ID = "p_demo";

export function createDemoState(_now: Date): State {
  return {
    version: 2,
    households: [],
    listings: [],
    likes: [],
    mandates: [],
    activity: [],
    script: {},
    conversations: [],
    messages: [],
  };
}

export function createBrowseState(now: Date): State {
  return createDemoState(now);
}
