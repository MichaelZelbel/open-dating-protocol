// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

// A copy without example profiles (an open preset) has none of the people the sections tell about.
vi.mock("@/protocol/demo-data", async (original) => ({
  ...(await original<typeof import("@/protocol/demo-data")>()),
  createDemoState: () => ({ households: [], listings: [], likes: [], knocks: [] }) as never,
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));

import { Couples, WhoIsHere } from "./FrontSections";

afterEach(cleanup);

it("leads from the made-up examples to the fictional profiles on Browse", () => {
  const { getByRole } = render(<WhoIsHere />);
  expect(getByRole("link", { name: "Browse fictional sample profiles" }).getAttribute("href")).toBe(
    "/browse",
  );
});

it("leaves out the group example when the app ships no example profiles", () => {
  const { container } = render(<Couples />);
  expect(container.innerHTML).toBe("");
});
