import { afterEach, describe, expect, it, vi } from "vitest";
import { Route as AppRoute } from "./odp-app[.]json";
import { Route as MetadataRoute } from "./odp-client-metadata[.]json";

type Handlers = { server: { handlers: { GET: (ctx: { request: Request }) => Response } } };
const get = (route: unknown) => ((route as { options: Handlers }).options).server.handlers.GET({ request: new Request("https://site.test/x") });

describe("an invalid ODP_APP_ID", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it("is refused by both routes with the setting named in the answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("ODP_APP_ID", "City Walks!");
    for (const route of [AppRoute, MetadataRoute]) {
      const response = get(route);
      expect(response.status).toBe(500);
      expect(((await response.json()) as { error: string }).error).toContain("ODP_APP_ID");
    }
  });

  it("serves a valid id", async () => {
    vi.stubEnv("ODP_APP_ID", "city-walks");
    expect(await get(AppRoute).json()).toEqual({ appId: "city-walks" });
    expect(get(MetadataRoute).status).toBe(200);
  });
});
