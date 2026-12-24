import { describe, expect, it } from "vitest";
import { confirmAddress, nextFromSegment, nextSegment, safeNext } from "./auth-next";

const KEEP = "/together/r#2a1b3c&keep=2a1b3cd&areas=intimacy&roles=leader.slow-burner";

describe("the page a confirmation link leads on to", () => {
  it("travels in the path, so the email can add its own ?token_hash=", () => {
    const address = confirmAddress("https://cherishly.love", KEEP);
    expect(address).toMatch(/^https:\/\/cherishly\.love\/auth\/confirm\/[A-Za-z0-9_-]+$/);
    const withCode = new URL(`${address}?token_hash=abc&type=signup`);
    expect(withCode.searchParams.get("token_hash")).toBe("abc");
    expect(nextFromSegment(withCode.pathname.split("/").at(-1)!)).toBe(KEEP);
  });

  it("round-trips any path of this site, also one with other letters", () => {
    for (const next of [KEEP, "/likes", "/browse?x=1#y", "/profile/ünïcode"])
      expect(nextFromSegment(nextSegment(next))).toBe(next);
  });

  it("is the plain address without a page to go on to", () => {
    expect(confirmAddress("https://cherishly.love")).toBe("https://cherishly.love/auth/confirm");
    expect(confirmAddress("https://cherishly.love", "")).toBe(
      "https://cherishly.love/auth/confirm",
    );
  });

  it("never leads to another site", () => {
    for (const bad of [
      "/\t/evil.com",
      "/\n/evil.com",
      "/%09/evil.com",
      "/%2F%2Fevil.com",
      "/%2f/evil.com",
      "/ x",
      "/\u007fx",
      "https://evil.test/x",
      "//evil.test",
      "/\\evil.test",
      "javascript:alert(1)",
    ]) {
      expect(safeNext(bad)).toBeNull();
      expect(confirmAddress("https://cherishly.love", bad)).toBe(
        "https://cherishly.love/auth/confirm",
      );
      expect(nextFromSegment(nextSegment(bad))).toBeNull();
    }
    expect(nextFromSegment("not base64!")).toBeNull();
    expect(nextFromSegment("")).toBeNull();
  });

  it("keeps a normal path of this site as it is, and rejects the five attacks by name", () => {
    expect(safeNext("/browse?x=1#y")).toBe("/browse?x=1#y");
    expect(safeNext("/invite/abc")).toBe("/invite/abc");
    for (const bad of [
      "/\\evil.com",
      "//evil.com",
      "/%5Cevil.com",
      "javascript:alert(1)",
      "",
      null,
      undefined,
    ])
      expect(safeNext(bad)).toBeNull();
  });
});
