import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readConsent } from "@/lib/consent";

// The cookie banner asks only where there is something to ask: Cherishly's own site counts visits
// after a yes, an app somebody runs from the open code counts none.
const site = vi.hoisted(() => ({ legal: "cherishly" }));
vi.mock("@/config/settings", async (original) => {
  const real = await original<typeof import("@/config/settings")>();
  return { ...real, settings: () => ({ ...real.settings(), legal: site.legal }) };
});
vi.mock("@/state/demo", () => ({
  useDemo: () => ({ state: null, me: null, ready: true }),
  useFinishSignUp: () => {},
}));
vi.mock("@/lib/cherishly/api", () => ({ signOut: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => options,
  Link: () => null,
  useNavigate: () => vi.fn(),
  useRouterState: () => "/",
}));

import { ConsentBanner } from "./Chrome";
import { Cookies } from "@/routes/cookies";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("the cookie banner", () => {
  it("asks on Cherishly's own site, with both answers", async () => {
    site.legal = "cherishly";
    render(<ConsentBanner />);
    expect(await screen.findByText(/we also count your visits/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Just the essentials" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Accept all" })).toBeTruthy();
  });

  it("says one true sentence where no visits are counted, and never grants anything", async () => {
    site.legal = "operator";
    render(<ConsentBanner />);
    expect(
      await screen.findByText(/This site uses only the cookies it needs to work\./),
    ).toBeTruthy();
    expect(screen.queryByText(/count your visits/)).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(readConsent()).toBe("essential");
  });

  it("leads to a cookie page that says the same", () => {
    site.legal = "operator";
    const { container, unmount } = render(<Cookies />);
    expect(container.textContent).not.toMatch(/Accept all|statistics/i);
    unmount();
    site.legal = "cherishly";
    expect(render(<Cookies />).container.textContent).toMatch(/Statistics, only with your consent/);
  });
});
