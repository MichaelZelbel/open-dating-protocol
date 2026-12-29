import { describe, expect, it } from "vitest";
import { memberMessage } from "./member-error";

class WithStatus extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

describe("what a member reads when something went wrong", () => {
  it("never shows the browser's own words for a lost connection", () => {
    expect(memberMessage(new TypeError("Failed to fetch"), "Could not save.")).toMatch(
      /could not reach .*connection/i,
    );
    expect(
      memberMessage(new TypeError("NetworkError when attempting to fetch resource."), "x"),
    ).toMatch(/connection/i);
  });

  it("never shows a server's technical line", () => {
    expect(
      memberMessage(
        new WithStatus(500, "Space request failed (500)"),
        "Your gallery could not be saved.",
      ),
    ).toBe("Your gallery could not be saved.");
    expect(memberMessage(new Error("Space request failed (500)"), "Try again later.")).toBe(
      "Try again later.",
    );
  });

  it("lets the app's own written sentences through", () => {
    expect(memberMessage(new Error("That file is too large."), "fallback")).toBe(
      "That file is too large.",
    );
  });

  it("uses the fallback for something that is not an error at all", () => {
    expect(memberMessage("boom", "Something went wrong.")).toBe("Something went wrong.");
    expect(memberMessage(undefined, "Something went wrong.")).toBe("Something went wrong.");
  });

  it("keeps technical words away from members even in a sentence", () => {
    expect(memberMessage(new Error("Could not verify did:plc:abc."), "Try again.")).toBe(
      "Try again.",
    );
  });
});
