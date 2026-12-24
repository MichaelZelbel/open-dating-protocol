// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

// A copy without example profiles (an open preset) has none of the people the sections tell about.
vi.mock("@/protocol/demo-data", async (original) => ({
  ...(await original<typeof import("@/protocol/demo-data")>()),
  createDemoState: () => ({ households: [], listings: [], likes: [], knocks: [] }) as never,
}));

import { Couples } from "./FrontSections";

afterEach(cleanup);

it("leaves out the group example when the app ships no example profiles", () => {
  const { container } = render(<Couples />);
  expect(container.innerHTML).toBe("");
});
