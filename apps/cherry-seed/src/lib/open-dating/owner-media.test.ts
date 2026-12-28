import { afterEach, describe, expect, it, vi } from "vitest";
import { readOwnerGallery } from "./owner-media";

vi.mock("@/lib/cherishly/client", () => ({
  backendUrl: () => "https://db.test",
  backendKey: () => "publishable",
  db: () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: "token" } } }) },
  }),
}));

describe("readOwnerGallery", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps each item's check state when it is one it knows, and drops any other", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              images: [
                { index: 0, alt: "A", state: "checking" },
                { index: 1, alt: "B", state: "approved" },
                { index: 2, alt: "C", state: "kept_off", notShown: "It looks like an ad." },
              ],
              videos: [{ index: 0, alt: "V", state: "shown" }],
            }),
            { headers: { "content-type": "application/json" } },
          ),
      ),
    );
    expect(await readOwnerGallery("hh_a")).toEqual({
      images: [
        { index: 0, alt: "A", state: "checking" },
        { index: 1, alt: "B" },
        { index: 2, alt: "C", state: "kept_off", notShown: "It looks like an ad." },
      ],
      videos: [{ index: 0, alt: "V", state: "shown" }],
    });
  });

  it("says it when a home takes no more requests for now", async () => {
    const busy = "Too many requests right now. Try again in a few minutes.";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ code: "too_many_requests", error: busy }, { status: 429 })),
    );
    await expect(readOwnerGallery("hh_a")).rejects.toThrow(busy);
  });
});
