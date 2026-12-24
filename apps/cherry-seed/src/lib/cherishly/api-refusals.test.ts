import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDemoState } from "@/protocol/demo-data";
import { ProtocolError } from "@/protocol/rules";

// Two answers that must say what really happened: a second profile (an account has one), and
// "Sign out everywhere" when the server could not end the other sessions.
const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  rpc: vi.fn(),
  signOut: vi.fn(),
  savePortableProfile: vi.fn(),
  bindPortableProfile: vi.fn(),
  clearLocalLeftovers: vi.fn(),
}));
vi.mock("./client", () => ({
  db: () => ({ rpc: mocks.rpc, auth: { signOut: mocks.signOut } }),
}));
vi.mock("./rpc", () => ({ call: mocks.call }));
vi.mock("./local-leftovers", () => ({ clearLocalLeftovers: mocks.clearLocalLeftovers }));
vi.mock("@/lib/open-dating/auth", () => ({
  LAB_ENABLED: false,
  OwnerSpaceRequired: class OwnerSpaceRequired extends Error {},
  requireOwnerSpace: () => {},
  restoreSpace: () =>
    Promise.resolve({ did: "did:plc:sam", managed: true, space: { getProfile: () => null } }),
}));
vi.mock("@/lib/open-dating/bridge", () => ({
  savePortableProfile: mocks.savePortableProfile,
  bindPortableProfile: mocks.bindPortableProfile,
}));
vi.mock("@/extensions/registry", () => ({ runAfterSave: () => {} }));

import { finishWizard, signOutEverywhere } from "./api";

const listing = {
  meet: ["Woman"],
  open_to: ["friendship"],
  where: ["vrchat"],
  headline: "Friendship",
  note: "",
  boundaries: [],
  when: { kind: "open" },
} as never;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rpc.mockResolvedValue({ data: { did: "did:plc:sam" }, error: null });
  mocks.savePortableProfile.mockResolvedValue(undefined);
  mocks.bindPortableProfile.mockResolvedValue(undefined);
  mocks.clearLocalLeftovers.mockResolvedValue(undefined);
});

describe("creating a profile when the account has one already", () => {
  it("is refused before anything is written, with a way to the profile there is", async () => {
    // Sam's account has a profile (a listing of its own, whatever else the demo data holds)
    const state = {
      ...createDemoState(new Date()),
      listings: [
        {
          ...(listing as object),
          id: "l_sam",
          household_id: "hh_sam_alex",
          status: "on",
          posted_via: "person",
          created_at: "2026-01-01T00:00:00.000Z",
          last_confirmed_at: "2026-01-01T00:00:00.000Z",
        },
      ],
    } as never;
    const me = { person_id: "p_sam", household_id: "hh_sam_alex" };
    mocks.call.mockImplementation((_rpc: unknown, fn: string) =>
      fn === "browse_view" ? Promise.resolve({ state, me }) : Promise.reject(new Error(fn)),
    );
    const r = await finishWizard({ listing });
    expect(r).toMatchObject({ ok: false, code: "has_profile" });
    expect(!r.ok && r.error).toMatch(/My profile/);
    expect(mocks.savePortableProfile).not.toHaveBeenCalled();
    expect(mocks.call).not.toHaveBeenCalledWith(
      expect.anything(),
      "finish_wizard",
      expect.anything(),
    );
  });

  it("says so when the database refuses it, instead of asking to retry the same save", async () => {
    const state = { ...createDemoState(new Date()), listings: [] };
    const me = { person_id: "p_sam", household_id: "hh_sam_alex" };
    mocks.call.mockImplementation((_rpc: unknown, fn: string) =>
      fn === "browse_view"
        ? Promise.resolve({ state, me })
        : Promise.reject(new ProtocolError("has_profile", "Your account already has a profile.")),
    );
    const r = await finishWizard({ listing });
    expect(r).toMatchObject({ ok: false, code: "has_profile" });
    expect(!r.ok && r.error).not.toMatch(/retry the same save/);
  });

  it("still asks to retry when the database refuses for another reason", async () => {
    const state = { ...createDemoState(new Date()), listings: [] };
    const me = { person_id: "p_sam", household_id: "hh_sam_alex" };
    mocks.call.mockImplementation((_rpc: unknown, fn: string) =>
      fn === "browse_view"
        ? Promise.resolve({ state, me })
        : Promise.reject(new ProtocolError("error", "Something went wrong.")),
    );
    const r = await finishWizard({ listing });
    expect(r).toMatchObject({ ok: false, code: "space_partial" });
  });
});

describe("signing out everywhere", () => {
  it("says it worked when the server ended every session", async () => {
    mocks.signOut.mockResolvedValue({ error: null });
    expect(await signOutEverywhere()).toEqual({ ok: true });
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: "global" });
    expect(mocks.clearLocalLeftovers).toHaveBeenCalled();
  });

  it("signs out this device but says the others are not yet, when the server could not end them", async () => {
    mocks.signOut.mockImplementation(({ scope }: { scope: string }) =>
      Promise.resolve({ error: scope === "global" ? { message: "Failed to fetch" } : null }),
    );
    const r = await signOutEverywhere();
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/signed out on this device/);
    expect(!r.ok && r.error).toMatch(/other devices could not be signed out yet/);
    expect(!r.ok && r.error).toMatch(/Sign in again/);
    expect(mocks.signOut).toHaveBeenLastCalledWith({ scope: "local" });
    expect(mocks.clearLocalLeftovers).toHaveBeenCalled();
  });

  it("does the same when the request itself fails", async () => {
    mocks.signOut.mockImplementation(({ scope }: { scope: string }) =>
      scope === "global" ? Promise.reject(new Error("offline")) : Promise.resolve({ error: null }),
    );
    const r = await signOutEverywhere();
    expect(r.ok).toBe(false);
    expect(mocks.signOut).toHaveBeenLastCalledWith({ scope: "local" });
  });
});
