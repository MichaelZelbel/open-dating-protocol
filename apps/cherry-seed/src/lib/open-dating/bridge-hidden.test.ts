// Hiding, showing and editing a profile whose original is in the member's own account.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Value = Record<string, unknown>;
const mocks = vi.hoisted(() => ({
  profile: null as Record<string, unknown> | null,
  listing: null as Record<string, unknown> | null,
  invoke: vi.fn(),
  saveProfile: vi.fn(),
  saveListing: vi.fn(),
  putRawRecord: vi.fn(),
}));
vi.mock("./auth", () => ({
  LAB_ENABLED: false,
  requireOwnerSpace: () => {},
  restoreSpace: async () => ({
    did: "did:plc:anna",
    ownerSpace: true,
    managed: true,
    own: false,
    space: {
      getProfile: async () => mocks.profile,
      getListingEntry: async () => mocks.listing && { rkey: "3lzaaaaaaaaaa", value: mocks.listing },
      saveProfile: mocks.saveProfile,
      saveListing: mocks.saveListing,
      putRawRecord: mocks.putRawRecord,
    },
  }),
}));
vi.mock("@/lib/cherishly/client", () => ({
  db: () => ({
    rpc: async (name: string) => ({
      data:
        name === "my_odp_link"
          ? { household_id: "hh_anna", did: "did:plc:anna" }
          : name === "my_odp_member_keys"
            ? {}
            : { me: { person_id: "p_anna", household_id: "hh_anna" } },
      error: null,
    }),
    functions: { invoke: mocks.invoke },
  }),
}));

import type { FinishInput, Me } from "@/lib/cherishly/api";
import type { State } from "@/protocol/types";
import { listingForWrite, savePortableProfile, syncPortableFromState } from "./bridge";

const me = { person_id: "p_anna", household_id: "hh_anna", name: "Anna", age: 34 } as Me;
const state = (status: string, emptied = false) =>
  ({
    households: [
      {
        id: "hh_anna",
        kind: "single",
        display_name: emptied ? "Removed profile" : "Anna",
        about: emptied ? "" : "I bake bread.",
        people: [
          emptied
            ? { id: "p_anna", name: "Member", age: 0, genders: ["Another word"], joined: true }
            : { id: "p_anna", name: "Anna", age: 34, genders: ["Woman"], joined: true },
        ],
      },
    ],
    listings: [
      {
        id: "li_anna",
        household_id: "hh_anna",
        status,
        headline: emptied ? "Removed profile" : "Bread",
        open_to: emptied ? [] : ["dating"],
        retired: false,
      },
    ],
  }) as unknown as State;

const edit = {
  household: { kind: "single", me: { genders: ["Woman"] }, partners: [], about: "New words" },
  listing: { meet: ["Man"], open_to: ["dating"], where: ["vrchat"], headline: "New words" },
  edit_listing_id: "li_anna",
} as unknown as FinishInput;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.profile = { displayName: "Anna", people: [{ name: "Anna", age: 34 }] };
  mocks.listing = { headline: "Bread", status: "off" };
  mocks.invoke.mockResolvedValue({ data: { ok: true, active: true }, error: null });
});

describe("an edit keeps the profile as visible as it was", () => {
  it("does not show a hidden profile, and a new one starts visible", async () => {
    await savePortableProfile(edit, me, state("off"));
    expect((mocks.saveListing.mock.calls[0]?.[1] as Value)["status"]).toBe("off");
    await savePortableProfile(edit, me, state("on"));
    expect((mocks.saveListing.mock.calls[1]?.[1] as Value)["status"]).toBe("on");
    const nobody = { households: [], listings: [] } as unknown as State;
    const { edit_listing_id: _none, ...fresh } = edit;
    expect(listingForWrite(fresh, state("on").households[0]!, nobody).status).toBe("on");
  });
});

it("keeps a hidden profile hidden whatever its headline says", () => {
  const board = state("off");
  board.listings[0]!.headline = "Removed profile";
  expect(listingForWrite(edit, board.households[0]!, board).status).toBe("off");
  const gone = state("off", true);
  expect(listingForWrite(edit, gone.households[0]!, gone).status).toBe("on");
});

describe("showing a hidden profile again", () => {
  it("is visible at once: the server reads the account right after the change", async () => {
    await syncPortableFromState(me, state("on"));
    expect(mocks.saveListing).toHaveBeenCalledOnce();
    expect(mocks.invoke).toHaveBeenCalledWith("odp-bind", { body: { operation: "refreshOwner" } });
    expect(mocks.invoke.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.saveListing.mock.invocationCallOrder[0]!,
    );
  });

  it("asks once more when the server is busy, and never fails the change itself", async () => {
    vi.useFakeTimers();
    try {
      mocks.invoke.mockResolvedValue({ data: null, error: new Error("409") });
      const done = syncPortableFromState(me, state("on"));
      await vi.runAllTimersAsync();
      await done;
      expect(mocks.invoke).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never writes the stand-ins of an emptied copy over the original", async () => {
    await syncPortableFromState(me, state("on", true));
    expect(mocks.saveProfile).not.toHaveBeenCalled();
    expect(mocks.saveListing).not.toHaveBeenCalled();
    expect(mocks.putRawRecord).toHaveBeenCalledWith(
      "did:plc:anna",
      "com.opendatingprotocol.listing",
      { headline: "Bread", status: "on" },
      "3lzaaaaaaaaaa",
    );
    expect(mocks.invoke).toHaveBeenCalledOnce();
  });

  it("says what to do when the copy is empty and there is no original either", async () => {
    for (const gone of ["profile", "listing"] as const) {
      mocks.profile = { displayName: "Anna" };
      mocks.listing = { headline: "Bread" };
      mocks[gone] = null;
      await expect(syncPortableFromState(me, state("on", true))).rejects.toThrow(
        "Your profile is empty. Fill it in under My profile and save it.",
      );
    }
    expect(mocks.putRawRecord).not.toHaveBeenCalled();
    expect(mocks.saveProfile).not.toHaveBeenCalled();
  });
});
