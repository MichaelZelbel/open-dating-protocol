import { beforeEach, describe, expect, it } from "vitest";
import { CONSENT_KEY, LEGACY_CONSENT_KEY, readConsent } from "./consent";
import { DRAFT_KEY, hasDraft, moveLegacyDraft } from "./draft";

// The site was called Porchlight until 2026-11-13. What a visitor stored under the old keys must
// still count, and move over to the new keys.
describe("storage keys from before the rename", () => {
  beforeEach(() => localStorage.clear());

  it("uses the cherishly-* names", () => {
    expect(CONSENT_KEY).toBe("cherishly-consent");
    expect(LEGACY_CONSENT_KEY).toBe("porchlight-consent");
    expect(DRAFT_KEY).toBe("cherishly-light-draft");
  });

  it("keeps a cookie choice made under the old key and moves it", () => {
    localStorage.setItem("porchlight-consent", "all");
    expect(readConsent()).toBe("all");
    expect(localStorage.getItem("cherishly-consent")).toBe("all");
    expect(localStorage.getItem("porchlight-consent")).toBeNull();
  });

  it("lets a choice under the new key win over an old one", () => {
    localStorage.setItem("cherishly-consent", "essential");
    localStorage.setItem("porchlight-consent", "all");
    expect(readConsent()).toBe("essential");
    expect(localStorage.getItem("porchlight-consent")).toBeNull();
  });

  it("asks again when there is no choice under either key", () => {
    expect(readConsent()).toBeNull();
  });

  it("moves a light draft from the old key", () => {
    const draft = JSON.stringify({ draft: { headline: "Dinner" }, step: 3 });
    localStorage.setItem("porchlight-light-draft", draft);
    expect(hasDraft()).toBe(true);
    expect(localStorage.getItem("cherishly-light-draft")).toBe(draft);
    expect(localStorage.getItem("porchlight-light-draft")).toBeNull();
  });

  it("does not overwrite a newer draft with an old one", () => {
    localStorage.setItem("cherishly-light-draft", "new");
    localStorage.setItem("porchlight-light-draft", "old");
    moveLegacyDraft();
    expect(localStorage.getItem("cherishly-light-draft")).toBe("new");
    expect(localStorage.getItem("porchlight-light-draft")).toBeNull();
  });

  it("finds no draft when there is none", () => {
    expect(hasDraft()).toBe(false);
  });
});
