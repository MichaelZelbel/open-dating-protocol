import { beforeEach, describe, expect, it } from "vitest";
import { CONSENT_KEY, readConsent } from "./consent";
import { DRAFT_KEY, hasDraft } from "./draft";

describe("storage keys", () => {
  beforeEach(() => localStorage.clear());

  it("uses the cherishly-* names", () => {
    expect(CONSENT_KEY).toBe("cherishly-consent");
    expect(DRAFT_KEY).toBe("cherishly-listing-draft");
  });

  it("reads a cookie choice from the key", () => {
    localStorage.setItem(CONSENT_KEY, "essential");
    expect(readConsent()).toBe("essential");
  });

  it("asks again when there is no choice", () => {
    expect(readConsent()).toBeNull();
  });

  it("finds a draft only when there is one", () => {
    expect(hasDraft()).toBe(false);
    localStorage.setItem(DRAFT_KEY, "{}");
    expect(hasDraft()).toBe(true);
  });
});
