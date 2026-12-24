import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { createBrowseState, createDemoState } from "@/protocol/demo-data";

const mocks = vi.hoisted(() => ({ useDemo: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => options,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@/state/demo", () => ({ useDemo: mocks.useDemo }));
vi.mock("@/lib/open-dating/chat-import", () => ({
  useChatLook: () => ({ reading: "account", end: null, times: 0 }),
}));

import { Route } from "./index";

const Page = (Route as unknown as { component: () => ReactNode }).component;

describe("Browse for someone whose own dating account was not read yet", () => {
  it("says why it is empty, and does not ask them to want something else", () => {
    // as the database answers then: their own profile and the samples, nobody real
    const own = createDemoState(new Date());
    const state = {
      ...createBrowseState(new Date()),
      households: own.households.filter((h) => h.id === "hh_sam_alex"),
      listings: own.listings.filter((l) => l.household_id === "hh_sam_alex"),
    };
    mocks.useDemo.mockReturnValue({
      state,
      now: new Date(),
      me: { person_id: "p_sam", name: "Sam", household_id: "hh_sam_alex", reading: true },
      ready: true,
      error: null,
      reload: vi.fn(),
    });
    render(<Page />);
    expect(screen.getByText(/^We first look at who you blocked in other dating apps/)).toBeTruthy();
    expect(
      screen.getByText("Real profiles show here as soon as your own profile does."),
    ).toBeTruthy();
    expect(screen.queryByText(/No real profile fits yours/)).toBeNull();
  });
});
