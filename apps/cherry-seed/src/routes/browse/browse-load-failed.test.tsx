import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ useDemo: vi.fn(), reload: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => options,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@/state/demo", () => ({ useDemo: mocks.useDemo }));

import { Route } from "./index";

const Page = (Route as unknown as { component: () => ReactNode }).component;

function open(error: string | null) {
  mocks.useDemo.mockReturnValue({
    state: null,
    now: new Date("2026-12-16T12:00:00Z"),
    me: null,
    ready: false,
    error,
    reload: mocks.reload,
  });
  return render(<Page />);
}

describe("Browse when its board cannot be loaded", () => {
  beforeEach(() => vi.clearAllMocks());

  it("waits while the board is on its way", () => {
    open(null);
    expect(screen.getByText("Opening Browse…")).toBeTruthy();
  });

  it("ends the wait with a way to try again once loading failed", async () => {
    let finish = () => {};
    mocks.reload.mockReturnValue(new Promise<void>((done) => (finish = done)));
    open("Cherishly could not load right now. Reload to try again.");
    expect(screen.queryByText("Opening Browse…")).toBeNull();
    expect(screen.getByRole("heading", { name: "Browse did not load." })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mocks.reload).toHaveBeenCalledTimes(1);
    expect(
      (screen.getByRole("button", { name: "Trying again…" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await act(async () => finish());
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
