import { act, render, renderHook } from "@testing-library/react";
import { useEffect, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/open-dating/draft-media", () => ({ writeMediaDraft: () => Promise.resolve() }));
import { DRAFT_KEY } from "@/lib/draft";
import { clearLocalLeftovers, DRAFT_OWNER_KEY, stampDrafts } from "./local-leftovers";
import { useDraftOwner } from "./use-draft-owner";

// The wizard in small: words in memory, saved by an effect, stamped with the account.
function Wizard({ account }: { account: string | null }) {
  const [words, setWords] = useState("A's private words");
  const { stale } = useDraftOwner(account, true, () => setWords(""));
  useEffect(() => {
    if (stale) return;
    stampDrafts(account);
    localStorage.setItem(DRAFT_KEY, words);
  }, [words, account, stale]);
  return <p>{words}</p>;
}

describe("signing out while the wizard is open", () => {
  beforeEach(() => localStorage.clear());

  it("does not save the signed-out account's words again as a visitor's", async () => {
    const { rerender, container } = render(<Wizard account="a" />);
    expect(localStorage.getItem(DRAFT_KEY)).toBe("A's private words");
    expect(JSON.parse(localStorage.getItem(DRAFT_OWNER_KEY)!)).toEqual({ id: "a" });

    // the sign-out handler clears, then the account goes away
    await act(async () => {
      await clearLocalLeftovers();
      rerender(<Wizard account={null} />);
    });
    expect(container.textContent).toBe("");
    expect(localStorage.getItem(DRAFT_KEY)).not.toContain("private");
    expect(localStorage.getItem(DRAFT_OWNER_KEY)).not.toContain("a");
  });

  it("a visitor's words are adopted by the account that signs in", async () => {
    const { rerender, container } = render(<Wizard account={null} />);
    await act(async () => rerender(<Wizard account="b" />));
    expect(container.textContent).toBe("A's private words");
    expect(JSON.parse(localStorage.getItem(DRAFT_OWNER_KEY)!)).toEqual({ id: "b" });
  });

  it("another account replacing this one starts empty", async () => {
    const { rerender, container } = render(<Wizard account="a" />);
    await act(async () => rerender(<Wizard account="b" />));
    expect(container.textContent).toBe("");
  });

  it("reports stale only for a signed-in owner that left", () => {
    const reset = vi.fn();
    const { result, rerender } = renderHook(({ id }) => useDraftOwner(id, true, reset), {
      initialProps: { id: "a" as string | null },
    });
    expect(result.current.stale).toBe(false);
    rerender({ id: null });
    expect(reset).toHaveBeenCalledTimes(1);
  });
});
