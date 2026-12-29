import { beforeEach, describe, expect, it, vi } from "vitest";

const writeMediaDraft = vi.fn();
vi.mock("@/lib/open-dating/draft-media", () => ({
  writeMediaDraft: (d: unknown) => writeMediaDraft(d),
}));
const dropPermission = vi.fn();
vi.mock("@/lib/open-dating/auth", () => ({ dropPermission: (did: string) => dropPermission(did) }));
import { DRAFT_KEY, PICTURE_DRAFT_KEY } from "@/lib/draft";
import { LEAVING_KEY } from "@/lib/open-dating/account-return";
import {
  clearLocalLeftovers,
  discardForeignDrafts,
  draftsAreForeign,
  BLUESKY_ATTEMPT_KEY,
  BLUESKY_JOIN_KEY,
  HOME_PERMISSION_KEY,
  noteAccount,
  stampDrafts,
  TOGETHER_HIDDEN_KEY,
  TOGETHER_KEEP_KEY,
  TOGETHER_MINE_KEY,
} from "./local-leftovers";

const fill = () => {
  for (const k of [
    DRAFT_KEY,
    PICTURE_DRAFT_KEY,
    TOGETHER_HIDDEN_KEY,
    TOGETHER_KEEP_KEY,
    TOGETHER_MINE_KEY,
  ])
    localStorage.setItem(k, "x");
};

describe("local leftovers", () => {
  beforeEach(() => {
    localStorage.clear();
    writeMediaDraft.mockReset();
    writeMediaDraft.mockResolvedValue(undefined);
  });

  it("removes what the Bluesky sign-in kept, when somebody signs out or the account is deleted", async () => {
    localStorage.setItem(BLUESKY_ATTEMPT_KEY, "x");
    localStorage.setItem(BLUESKY_JOIN_KEY, "x");
    await clearLocalLeftovers();
    expect(localStorage.getItem(BLUESKY_ATTEMPT_KEY)).toBeNull();
    expect(localStorage.getItem(BLUESKY_JOIN_KEY)).toBeNull();
  });

  it("hands back the permission for a dating account of the person's own, and only then", async () => {
    dropPermission.mockReset().mockResolvedValue(undefined);
    localStorage.setItem(LEAVING_KEY, "x");
    await clearLocalLeftovers();
    expect(localStorage.getItem(LEAVING_KEY)).toBeNull();
    localStorage.setItem(HOME_PERMISSION_KEY, "did:plc:theirs");
    await clearLocalLeftovers();
    await vi.waitFor(() => expect(dropPermission).toHaveBeenCalledWith("did:plc:theirs"));
    expect(dropPermission).toHaveBeenCalledTimes(1);
  });

  it("clears the drafts, the Together answers and the kept result, and the gallery draft", async () => {
    fill();
    stampDrafts("a");
    await clearLocalLeftovers();
    expect(localStorage.length).toBe(0);
    expect(writeMediaDraft).toHaveBeenCalledWith(null);
  });

  it("does not throw when the gallery store fails", async () => {
    fill();
    writeMediaDraft.mockRejectedValue(new Error("blocked"));
    await expect(clearLocalLeftovers()).resolves.toBeUndefined();
    expect(localStorage.length).toBe(0);
  });

  describe("the stamp", () => {
    it("ignores a draft made by another account", () => {
      stampDrafts("a");
      expect(draftsAreForeign("a")).toBe(false);
      expect(draftsAreForeign("b")).toBe(true);
      expect(draftsAreForeign(null)).toBe(true);
    });

    it("lets the first account adopt a draft made while signed out", () => {
      expect(draftsAreForeign("b")).toBe(false);
      stampDrafts(null);
      expect(draftsAreForeign("b")).toBe(false);
      stampDrafts("b");
      expect(draftsAreForeign("b")).toBe(false);
      expect(draftsAreForeign("c")).toBe(true);
    });

    it("drops a foreign draft and keeps one of the same account", async () => {
      fill();
      stampDrafts("a");
      expect(await discardForeignDrafts("a")).toBe(false);
      expect(localStorage.getItem(DRAFT_KEY)).toBe("x");
      expect(await discardForeignDrafts("b")).toBe(true);
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
      expect(localStorage.getItem(PICTURE_DRAFT_KEY)).toBeNull();
      expect(writeMediaDraft).toHaveBeenCalledWith(null);
    });
  });

  describe("a different account signs in", () => {
    it("keeps a visitor's Together result when they sign up (first sign-in)", async () => {
      fill();
      await noteAccount("a");
      expect(localStorage.getItem(TOGETHER_KEEP_KEY)).toBe("x");
      expect(localStorage.getItem(TOGETHER_HIDDEN_KEY)).toBe("x");
    });

    it("keeps everything for the same account", async () => {
      await noteAccount("a");
      fill();
      await noteAccount("a");
      expect(localStorage.getItem(TOGETHER_KEEP_KEY)).toBe("x");
    });

    it("clears everything of the earlier account", async () => {
      await noteAccount("a");
      fill();
      await noteAccount("b");
      expect(localStorage.getItem(TOGETHER_KEEP_KEY)).toBeNull();
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
      expect(localStorage.getItem(TOGETHER_HIDDEN_KEY)).toBeNull();
      expect(writeMediaDraft).toHaveBeenCalledWith(null);
      // b is now the account on record
      fill();
      await noteAccount("b");
      expect(localStorage.getItem(TOGETHER_KEEP_KEY)).toBe("x");
    });
  });
});
