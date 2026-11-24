import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TagPicker } from "./TagPicker";

describe("TagPicker", () => {
  it("offers no 'Just for fun' group and loads a profile holding a removed tag", () => {
    render(
      <TagPicker
        value={{ tags: ["aries", "intj"], interests: [] }}
        onChange={vi.fn()}
        privateTagsAvailable={false}
      />,
    );
    expect(screen.queryByText("Just for fun")).toBeNull();
    expect(screen.getByText("Browse categories")).toBeTruthy();
  });
});
