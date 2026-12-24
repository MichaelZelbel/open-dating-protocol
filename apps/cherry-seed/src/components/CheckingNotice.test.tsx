import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CheckingNotice } from "./CheckingNotice";

describe("the notice of a profile that waits for its check", () => {
  it("shows nothing for a profile that is not waiting", () => {
    const { container } = render(<CheckingNotice checking={undefined} />);
    expect(container.textContent).toBe("");
  });

  it("tells the owner it will show shortly", () => {
    render(<CheckingNotice checking={true} />);
    expect(screen.getByText("Your profile is being checked and will show shortly.")).toBeTruthy();
  });
});
