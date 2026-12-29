import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { State } from "@/protocol/types";

// What Browse says about the fictional samples: one true thing. An app set up without them has
// none; when loading failed they could not be loaded; and only samples that are there are spoken of.
const mocks = vi.hoisted(() => ({ useDemo: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => options,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@/state/demo", () => ({ useDemo: mocks.useDemo }));
// the open app: no closed part puts words of its own in the header
vi.mock("@/extensions/registry", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  browseIntro: () => undefined,
  createProfileReplacement: () => undefined,
}));

import { Route } from "./index";

const Page = (Route as unknown as { component: () => ReactNode }).component;
const empty = { households: [], listings: [], likes: [], blocks: [], messages: [] };

function open(error: string | null) {
  mocks.useDemo.mockReturnValue({
    state: empty as unknown as State,
    now: new Date("2026-12-16T12:00:00Z"),
    me: null,
    ready: true,
    error,
    reload: vi.fn(),
  });
  return render(<Page />);
}

describe("Browse without samples", () => {
  beforeEach(() => vi.clearAllMocks());

  it("says there are none yet, and nowhere that some are shown", () => {
    open(null);
    expect(screen.getByText("There are no fictional samples here yet.")).toBeTruthy();
    expect(screen.queryByText(/You are viewing fictional samples/)).toBeNull();
    expect(screen.queryByText(/made up for you to explore/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("says they could not be loaded when loading failed, with a way to try again", () => {
    open("Cherishly could not finish loading your profile. Reload to try again.");
    expect(screen.getByText("The fictional samples could not be loaded.")).toBeTruthy();
    expect(screen.queryByText("There are no fictional samples here yet.")).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("offers a visitor to make a profile on the page, because a phone shows no menu bar", () => {
    open(null);
    expect(screen.getByRole("link", { name: "Create your profile" }).getAttribute("href")).toBe(
      "/profile/new",
    );
    expect(screen.getByRole("link", { name: "Sign in" })).toBeTruthy();
  });
});
