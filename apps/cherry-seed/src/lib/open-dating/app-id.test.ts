import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("fetchAppId", () => {
  it("asks the server once and remembers the answer", async () => {
    const fetchMock = vi.fn(async () => Response.json({ appId: "city-walks" }));
    vi.stubGlobal("fetch", fetchMock);
    const { fetchAppId } = await import("./app-id");
    expect(await fetchAppId()).toBe("city-walks");
    expect(await fetchAppId()).toBe("city-walks");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/odp-app.json");
  });

  it("never guesses an id and asks again after a failure", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("nope", { status: 500 }))
      .mockResolvedValueOnce(Response.json({ appId: "cherishly" }));
    vi.stubGlobal("fetch", fetchMock);
    const { fetchAppId } = await import("./app-id");
    await expect(fetchAppId()).rejects.toThrow();
    expect(await fetchAppId()).toBe("cherishly");
  });
});
