import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Couples } from "./FrontSections";

describe("Couples", () => {
  it("renders nothing when there is no sample match to show", () => {
    const { container } = render(<Couples />);
    expect(container).toBeEmptyDOMElement();
  });
});
