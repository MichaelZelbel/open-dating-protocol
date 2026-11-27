// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Couples } from "./FrontSections";

afterEach(cleanup);

it("leaves out the example couple when the app ships no example profiles", () => {
  const { container } = render(<Couples />);
  expect(container.innerHTML).toBe("");
});
