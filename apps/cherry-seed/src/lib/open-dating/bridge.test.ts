import { describe, expect, it, vi } from "vitest";

const deleteProfile = vi.fn(async () => {});
const managed = vi.fn(async () => ({ data: { ok: true }, error: null }));
let did = "did:plc:wrong";
vi.mock("./auth", () => ({
  LAB_ENABLED: false,
  restoreSpace: async () => ({ did, ownerSpace: true, managed: true, space: { deleteProfile } }),
}));
vi.mock("@/lib/cherishly/client", () => ({
  db: () => ({ rpc: async (name: string) => ({ data: name === "my_odp_link"
    ? { household_id: "hh1", did: "did:plc:linked" }
    : { me: { household_id: "hh1" } }, error: null }), functions: { invoke: managed } }),
}));
import { deletePortableProfile, householdForWrite, listingForWrite, validTiming } from "./bridge";
import type { State } from "@/protocol/types";
import type { FinishInput, Me } from "@/lib/cherishly/api";

describe("AT account ownership guard", () => {
  it("never deletes either profile when another AT account is connected", async () => {
    await expect(deletePortableProfile("hh1")).rejects.toThrow("linked to another identity");
    expect(deleteProfile).not.toHaveBeenCalled();
    expect(managed).not.toHaveBeenCalled();
  });

  it("has the server withdraw and remove an owned profile together", async () => {
    did = "did:plc:linked";
    await deletePortableProfile("hh1");
    expect(managed).toHaveBeenCalledWith("odp-managed", { body: { operation: "retire-sharing" } });
    expect(deleteProfile).not.toHaveBeenCalled();
  });
});

describe("Space listing availability", () => {
  it("does not treat missing or unknown timing as open", () => {
    expect(validTiming(undefined)).toBe(false);
    expect(validTiming({ kind: "someday" })).toBe(false);
    expect(validTiming({ kind: "window", from: "bad", to: "bad" })).toBe(false);
    expect(validTiming({ kind: "open" })).toBe(true);
  });
});

it("recreates an inactive source from entered fields rather than purged placeholders", () => {
  const me = { person_id: "p1", name: "Owner", age: 35 } as Me;
  const state = { households: [{ id: "hh1", kind: "single", display_name: "Removed profile", about: "",
    people: [{ id: "p1", name: "Member", age: 0, genders: ["Another word"], joined: true }] }],
    listings: [{ id: "li1", household_id: "hh1", status: "off", headline: "Removed profile", open_to: [], retired: false }] } as unknown as State;
  const input = { household: { kind: "single", me: { genders: ["Woman"] }, partners: [], about: "A fresh start" },
    listing: { meet: ["Woman"], open_to: ["dating"], where: ["vrchat"], headline: "A fresh start" },
    edit_listing_id: "li1" } as FinishInput;
  const household = householdForWrite(input, me, state);
  expect(household.people[0]?.name).toBe("Owner");
  expect(household.people[0]?.age).toBe(35);
  expect(household.about).toBe("A fresh start");
  expect(listingForWrite(input, household, state).status).toBe("on");
});
