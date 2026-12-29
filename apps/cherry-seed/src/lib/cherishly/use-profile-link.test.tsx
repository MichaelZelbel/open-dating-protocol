import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/open-dating/auth", () => ({ LAB_ENABLED: false }));
vi.mock("./client", () => ({ db: () => ({ rpc }) }));
import { useProfileLinked } from "./use-profile-link";

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("whether the profile can be in Browse", () => {
  beforeEach(() => {
    rpc.mockReset();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("says that there was no answer, and asks again until there is one", async () => {
    rpc
      .mockResolvedValueOnce({ data: null, error: { message: "down" } })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ data: { did: "did:plc:river" }, error: null });
    const { result } = renderHook(() => useProfileLinked("h_1"));
    expect(result.current).toBeNull();
    await pass(0);
    expect(result.current).toBe("failed");
    await pass(15_000);
    expect(result.current).toBe("failed");
    await pass(15_000);
    expect(result.current).toBe(true);
    await pass(60_000);
    expect(rpc).toHaveBeenCalledTimes(3);
  });

  it("stops asking when the page is left", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    const { unmount } = renderHook(() => useProfileLinked("h_1"));
    await pass(0);
    unmount();
    await pass(60_000);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("knows a profile without its link, and asks nothing without a profile", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const { result, rerender } = renderHook(({ id }) => useProfileLinked(id), {
      initialProps: { id: null as string | null },
    });
    await pass(0);
    expect([result.current, rpc.mock.calls.length]).toEqual([null, 0]);
    rerender({ id: "h_1" });
    await pass(0);
    expect(result.current).toBe(false);
  });
});
