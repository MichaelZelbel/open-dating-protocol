import { describe, expect, it } from "vitest";
import { sampleMediaRead, splitBrowse } from "./browse";
import { MemoryStore } from "@/protocol/store";
import { sendLike, setupHousehold, createListing } from "@/protocol/ops";
import type { Household, Listing, State } from "@/protocol/types";

const NOW = new Date("2026-11-16T12:00:00Z");
const REASON = "Your profile reads well and I would like an evening in VRChat with you.";

function emptyState(): State {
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
  } as unknown as State;
}

// A fictional sample as the server hands it over: an example profile the allowlist names, with no
// picture of its own and never verified.
function sample(
  ordinal: number,
  kind: Household["kind"] = "single",
): {
  household: Household;
  listing: Listing;
} {
  const id = `hh_odp_sample_${String(ordinal).padStart(2, "0")}`;
  return {
    household: {
      id,
      kind,
      display_name: `Fictional ${ordinal}`,
      people: [
        {
          id: `p_${id}`,
          name: `Sample ${ordinal}`,
          age: 29,
          genders: ["Woman"],
          boundaries: [],
          interests: [],
          joined: false,
          verified: false,
        },
      ],
      about: "Made up for Cherishly.",
      picture: "",
      picture_kind: "none",
      verified: false,
      last_active: NOW.toISOString(),
      example: true,
      sample: true,
    },
    listing: {
      id: `li_odp_sample_${String(ordinal).padStart(2, "0")}`,
      household_id: id,
      meet: ["Man"],
      open_to: ["dating"],
      where: kind === "single" ? ["vrchat"] : ["in_person"],
      headline: "A fictional sample profile",
      note: "Made up for Cherishly.",
      boundaries: [],
      when: { kind: "open" },
      status: "on",
      posted_via: "person",
      created_at: NOW.toISOString(),
      last_confirmed_at: NOW.toISOString(),
    } as Listing,
  };
}

function withSamples(count: number): State {
  const state = emptyState();
  for (let i = count; i >= 1; i--) {
    const { household, listing } = sample(i, i === 2 ? "couple" : "single");
    state.households.push(household);
    state.listings.push(listing);
  }
  return state;
}

describe("Browse keeps the fictional samples apart from real people", () => {
  it("shows the samples to a signed-out visitor, in the operator's order, and no real profile", () => {
    const state = withSamples(3);
    const { real, samples } = splitBrowse(state, NOW, null);
    expect(real).toEqual([]);
    expect(samples.map((item) => item.household.id)).toEqual([
      "hh_odp_sample_01",
      "hh_odp_sample_02",
      "hh_odp_sample_03",
    ]);
    expect(samples.every((item) => item.household.sample)).toBe(true);
    expect(samples.every((item) => !item.household.verified)).toBe(true);
    expect(samples.every((item) => item.household.picture === "")).toBe(true);
  });

  it("never lets a sample into the real board, however well it would match", () => {
    const state = withSamples(1);
    // Sample 01 is rewritten so it fits Fay both ways: it must still stay off the real board.
    state.households[0]!.people[0]!.genders = ["Woman"];
    state.listings[0]!.meet = ["Woman"];
    const store = new MemoryStore(() => state);
    const fay = { store, actor: "p_fay", now: () => NOW };
    const gil = { store, actor: "p_gil", now: () => NOW };
    setupHousehold(
      fay,
      "person",
      { kind: "single", me: { genders: ["Woman"] }, partners: [] },
      { name: "Fay", age: 30 },
    );
    createListing(fay, "person", {
      meet: ["Woman"],
      open_to: ["dating"],
      where: ["vrchat"],
      headline: "Fay in VR",
    });
    setupHousehold(
      gil,
      "person",
      { kind: "single", me: { genders: ["Woman"] }, partners: [] },
      { name: "Gil", age: 32 },
    );
    createListing(gil, "person", {
      meet: ["Woman"],
      open_to: ["dating"],
      where: ["vrchat"],
      headline: "Gil in VR",
    });

    const { real, samples } = splitBrowse(store.load(), NOW, "p_fay");
    expect(real.map((item) => item.listing.headline)).toEqual(["Gil in VR"]);
    expect(real.some((item) => item.household.sample)).toBe(false);
    expect(samples.map((item) => item.household.id)).toEqual(["hh_odp_sample_01"]);
  });

  it("shows the real profiles the server handed over as they are, and filters none out by fit", () => {
    // The server decides who a viewer may see (`sees_listing`), so Browse renders its list. Gil's
    // listing is for men only, so the browser's own fit check would reject it for Fay; it is shown
    // anyway, without a reason, because the server sent it.
    const store = new MemoryStore(() => emptyState());
    const fay = { store, actor: "p_fay", now: () => NOW };
    const gil = { store, actor: "p_gil", now: () => NOW };
    for (const [ctx, name] of [[fay, "Fay"], [gil, "Gil"]] as const) {
      setupHousehold(
        ctx,
        "person",
        { kind: "single", me: { genders: ["Woman"] }, partners: [] },
        { name, age: 30 },
      );
    }
    createListing(fay, "person", {
      meet: ["Woman"],
      open_to: ["dating"],
      where: ["vrchat"],
      headline: "Fay in VR",
    });
    createListing(gil, "person", {
      meet: ["Man"],
      open_to: ["dating"],
      where: ["vrchat"],
      headline: "Gil looks for men",
    });
    const { real } = splitBrowse(store.load(), NOW, "p_fay");
    expect(real.map((item) => item.listing.headline)).toEqual(["Gil looks for men"]);
    expect(real[0]?.why).toBeUndefined();
  });

  it("refuses a like to a sample with the same rule the database enforces", () => {
    const state = withSamples(1);
    const store = new MemoryStore(() => state);
    const ctx = { store, actor: "p_fay", now: () => NOW };
    setupHousehold(
      ctx,
      "person",
      { kind: "single", me: { genders: ["Woman"] }, partners: [] },
      { name: "Fay", age: 30 },
    );
    createListing(ctx, "person", {
      meet: ["Woman"],
      open_to: ["dating"],
      where: ["vrchat"],
      headline: "Fay in VR",
    });
    expect(() =>
      sendLike(ctx, "person", { listing_id: "li_odp_sample_01", reason: REASON }),
    ).toThrow(/fictional sample/i);
    expect(store.load().likes).toEqual([]);
  });

  it("applies the who and where filters to the samples too", () => {
    const state = withSamples(3);
    expect(
      splitBrowse(state, NOW, null, { kinds: ["couple"] }).samples.map((i) => i.household.id),
    ).toEqual(["hh_odp_sample_02"]);
    expect(splitBrowse(state, NOW, null, { where: ["in_person"] }).samples.length).toBe(1);
    expect(splitBrowse(state, NOW, null, { kinds: ["group"] }).samples).toEqual([]);
  });

  it("leaves a sample out while its listing is off, rather than showing an old copy", () => {
    const state = withSamples(2);
    state.listings[0]!.status = "off";
    expect(splitBrowse(state, NOW, null).samples.length).toBe(1);
  });

  it("says some sample art is missing until each sample has a loaded gallery", () => {
    const state = withSamples(2);
    expect(sampleMediaRead(splitBrowse(state, NOW, null).samples)).toBe(false);
    state.households.forEach(
      (h) => (h.odp_did = `did:web:demo-${h.id.slice(-2)}.pds.opendatingprotocol.com`),
    );
    expect(sampleMediaRead(splitBrowse(state, NOW, null).samples)).toBe(true);
    expect(sampleMediaRead([])).toBe(false);
  });

  it("counts a pictured sample and an intentionally empty sample as loaded", () => {
    const state = withSamples(2);
    // Signed-out visitors have no Space connection; the fictional samples carry bundled art.
    state.households[0]!.sample_media = {
      images: [{ url: "/images/people/sam-alex.webp", alt: "One", kind: "photo" }],
      videos: [],
    };
    expect(sampleMediaRead(splitBrowse(state, NOW, null).samples)).toBe(false);
    // Sample 10 keeps no picture on purpose: an empty gallery is read, not missing.
    state.households[1]!.sample_media = { images: [], videos: [] };
    expect(sampleMediaRead(splitBrowse(state, NOW, null).samples)).toBe(true);
  });
});
