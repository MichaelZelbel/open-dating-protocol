// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";

const world = vi.hoisted(() => ({
  link: null as { did: string; household_id: string } | null,
  /** null: this browser holds no permission for the account */
  connection: null as Record<string, unknown> | null,
  restore: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));
const demo = vi.hoisted(() => ({ reload: () => Promise.resolve(), notify: () => {} }));
vi.mock("@/state/demo", () => ({ useDemo: () => demo }));
vi.mock("@/lib/cherishly/client", () => ({
  db: () => ({
    rpc: async (fn: string) =>
      fn === "my_odp_link"
        ? { data: world.link, error: null }
        : {
            data: { me: { household_id: "hh" }, state: { households: [], listings: [] } },
            error: null,
          },
  }),
}));
vi.mock("@/lib/open-dating/auth", () => ({
  LAB_ENABLED: false,
  requireOwnerSpace: () => {},
  restoreSpace: world.restore,
}));
vi.mock("@/lib/open-dating/bridge", () => ({
  validTiming: () => true,
  bindPortableProfile: vi.fn(),
  deletePortableProfile: vi.fn(),
  ensureCherishlyListing: vi.fn(),
  migrateExistingProfile: vi.fn(),
  refreshPortableProjection: vi.fn(),
  removeMovedLegacyPicture: vi.fn(),
}));
vi.mock("@/components/OwnAccount", () => ({
  allowSentence: () => "Allow this app on this device to keep your profile up to date.",
  AllowButton: ({ account }: { account: { did: string; state: string } }) => (
    <button type="button">{`Allow (${account.state}, ${account.did})`}</button>
  ),
}));

import { OldProfileRepair } from "./OldProfileRepair";

beforeEach(() => {
  world.restore.mockReset();
  world.link = null;
  world.connection = null;
  world.restore.mockImplementation(async () => world.connection);
});
afterEach(cleanup);

describe("an older connected account on a device that was never allowed", () => {
  it("shows the Allow step for the account the profile is linked to", async () => {
    world.link = { did: DID, household_id: "hh" };
    render(<OldProfileRepair />);
    expect(await screen.findByRole("button", { name: `Allow (own, ${DID})` })).toBeTruthy();
    expect(screen.queryByText(/could not be prepared/)).toBeNull();
  });

  it("offers a Try again button when there is no link either", async () => {
    render(<OldProfileRepair />);
    expect(await screen.findByText(/could not be prepared/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(world.restore).toHaveBeenCalledTimes(2));
  });
});

describe("what the page says about the account", () => {
  it("uses no technical words", async () => {
    world.connection = {
      did: DID,
      space: {
        getProfile: async () => ({ people: [{ name: "Sam" }] }),
        getListingEntry: async () => ({ value: { status: "off", timing: {} }, rkey: "1" }),
      },
    };
    world.link = { did: DID, household_id: "hh" };
    const { container } = render(<OldProfileRepair />);
    await screen.findByText(/Show my profile/);
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/did:plc|\bAT\b|\bSpace\b|stable identity|matching view/);
  });
});
