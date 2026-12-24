import { afterEach, describe, expect, it, vi } from "vitest";
import { shareOrCopy } from "./clipboard";

const setNavigator = (share: unknown, writeText?: () => Promise<void>) => {
  Object.defineProperty(navigator, "share", { value: share, configurable: true });
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
};

afterEach(() => vi.restoreAllMocks());

describe("shareOrCopy", () => {
  it("hands the link to the share sheet", async () => {
    const share = vi.fn(() => Promise.resolve());
    setNavigator(share, () => Promise.reject(new Error("unused")));
    expect(await shareOrCopy("https://x.test/a")).toBe("shared");
    expect(share).toHaveBeenCalledWith({ url: "https://x.test/a" });
  });

  it("does not copy when the share sheet is closed", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    setNavigator(() => Promise.reject(new DOMException("closed", "AbortError")), writeText);
    expect(await shareOrCopy("https://x.test/a")).toBe("cancelled");
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copies when there is no share sheet or it fails", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    setNavigator(undefined, writeText);
    expect(await shareOrCopy("https://x.test/a")).toBe("copied");
    setNavigator(() => Promise.reject(new Error("no")), writeText);
    expect(await shareOrCopy("https://x.test/b")).toBe("copied");
    expect(writeText).toHaveBeenCalledTimes(2);
  });

  it("says so when nothing worked", async () => {
    setNavigator(undefined, () => Promise.reject(new Error("denied")));
    expect(await shareOrCopy("https://x.test/a")).toBe("failed");
  });
});
