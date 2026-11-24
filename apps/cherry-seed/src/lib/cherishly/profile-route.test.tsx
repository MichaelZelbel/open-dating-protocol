import { render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  useDemo: vi.fn(),
  hasProfile: false,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => options,
  useNavigate: () => mocks.navigate,
}));
vi.mock("@/state/demo", () => ({
  useDemo: mocks.useDemo,
  useRequireSignIn: () => true,
}));
vi.mock("@/protocol/ops", () => ({
  householdOfPerson: () => (mocks.hasProfile ? { id: "hh_own" } : null),
  profileOf: () => (mocks.hasProfile ? {} : null),
}));
vi.mock("@/components/ProfileWizard", () => ({ ProfileWizard: () => null }));

import { MyProfile } from "../../routes/profile.index";

describe("opening My profile", () => {
  it("waits for the Space check before deciding that an early projection has no profile", async () => {
    mocks.useDemo.mockReturnValue({ state: { households: [] }, me: { person_id: "p_own" }, profileCurrent: false });
    const page = render(<MyProfile />);
    expect(mocks.navigate).not.toHaveBeenCalled();

    mocks.useDemo.mockReturnValue({ state: { households: [] }, me: { person_id: "p_own" }, profileCurrent: true });
    page.rerender(<MyProfile />);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/profile/new", replace: true,
    }));
  });

  it("tells the owner when the profile is hidden, and says nothing otherwise", () => {
    mocks.hasProfile = true;
    const held = { at: "2026-11-23T10:00:00Z", reason: "Two members said so.", closed: false };
    mocks.useDemo.mockReturnValue({
      state: { households: [] },
      me: { person_id: "p_own", held },
      profileCurrent: true,
    });
    const page = render(<MyProfile />);
    expect(
      within(screen.getByRole("main")).getByText("Your profile is hidden while we look at it"),
    ).toBeTruthy();
    page.unmount();
    mocks.useDemo.mockReturnValue({
      state: { households: [] },
      me: { person_id: "p_own" },
      profileCurrent: true,
    });
    render(<MyProfile />);
    expect(screen.queryByText("Your profile is hidden while we look at it")).toBeNull();
  });
});
