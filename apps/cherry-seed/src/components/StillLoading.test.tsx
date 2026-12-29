import { fireEvent, render, screen } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("@/state/demo", () => ({ useDemo: () => app.current }));

import { StillLoading } from "./StillLoading";

describe("the wait for what the app loads first", () => {
  beforeEach(() => {
    app.current = { ready: false, error: null, reload: vi.fn(() => new Promise(() => {})) };
  });

  it("says what is being opened while it is on its way", () => {
    render(<StillLoading>Loading likes</StillLoading>);
    expect(screen.getByText("Loading likes")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("ends with a way to try again when it did not arrive", () => {
    app.current["error"] = "Cherishly could not load right now.";
    render(<StillLoading heading="h2">Loading likes</StillLoading>);
    expect(screen.queryByText("Loading likes")).toBeNull();
    expect(screen.getByRole("heading", { level: 2 })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(app.current["reload"]).toHaveBeenCalledTimes(1);
  });

  it("goes on waiting for the page's own reading when the app itself is there", () => {
    app.current = { ...app.current, ready: true, error: "Your profile could not be read." };
    render(<StillLoading>Opening the chat</StillLoading>);
    expect(screen.getByText("Opening the chat")).toBeTruthy();
  });

  // A new page that waits for the sign-in would otherwise say "Loading" for good without a connection.
  it("is what every page uses that waits for the sign-in", () => {
    const folder = join(process.cwd(), "src");
    const waiting = readdirSync(folder, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".tsx") && !name.includes(".test."))
      .filter((name) => {
        const code = readFileSync(join(folder, name), "utf8");
        return code.includes("= useRequireSignIn()") && !code.includes("<StillLoading");
      });
    expect(waiting).toEqual([]);
  });
});
