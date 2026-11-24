import { afterEach, describe, expect, it, vi } from "vitest";
import { clientMetadata } from "./client-metadata";
import { appId, appName, primarySpaceUri } from "./server-settings";

// The static file this route replaced, as it was served for cherishly.love.
const today = {
  client_id: "https://cherishly.love/odp-client-metadata.json",
  client_name: "Cherishly",
  client_uri: "https://cherishly.love",
  redirect_uris: ["https://cherishly.love/open-dating"],
  scope:
    "atproto blob:*/* space:com.opendatingprotocol.datingSpace?authority=did:plc:d3dxmnets3bsqzyrkuja6alw&skey=main",
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
  application_type: "web",
  dpop_bound_access_tokens: true,
};

afterEach(() => vi.unstubAllEnvs());

describe("client metadata", () => {
  it("is exactly today's document for cherishly.love with no setting", () => {
    const metadata = clientMetadata("https://cherishly.love", appName(), primarySpaceUri());
    expect(metadata).toEqual(today);
    expect(Object.keys(metadata)).toEqual(Object.keys(today));
    expect(appId()).toBe("cherishly");
  });

  it("names another site, app and home from its settings", () => {
    vi.stubEnv("ODP_APP_ID", "city-walks");
    vi.stubEnv("ODP_APP_NAME", "City Walks");
    vi.stubEnv(
      "ODP_HOMES",
      JSON.stringify({
        primary: "walks",
        homes: [
          {
            id: "walks",
            appJwk: { d: "secret" },
            spaceUri: "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/space/com.opendatingprotocol.datingSpace/main",
          },
        ],
      }),
    );
    const metadata = clientMetadata("https://city-walks.example", appName(), primarySpaceUri());
    expect(metadata.client_id).toBe("https://city-walks.example/odp-client-metadata.json");
    expect(metadata.client_name).toBe("City Walks");
    expect(metadata.redirect_uris).toEqual(["https://city-walks.example/open-dating"]);
    expect(metadata.scope).toContain("authority=did:plc:aaaaaaaaaaaaaaaaaaaaaaaa&skey=main");
    expect(JSON.stringify(metadata)).not.toContain("secret");
    expect(appId()).toBe("city-walks");
  });

  it("serves the brand Space when the primary is the public home", () => {
    const brandSpace = primarySpaceUri();
    vi.stubEnv("ODP_HOMES", JSON.stringify({ primary: "open-dating", homes: [{ id: "other", spaceUri: "at://x" }] }));
    expect(primarySpaceUri()).toBe(brandSpace);
    vi.stubEnv("ODP_HOMES", JSON.stringify({ homes: [{ id: "open-dating", name: "Public" }] }));
    expect(primarySpaceUri()).toBe(brandSpace);
  });

  it("refuses a primary home that ODP_HOMES does not describe, never the brand Space", () => {
    vi.stubEnv("ODP_HOMES", JSON.stringify({ primary: "typo", homes: [{ id: "walks", spaceUri: "at://x" }] }));
    expect(() => primarySpaceUri()).toThrow("names no primary home");
    vi.stubEnv("ODP_HOMES", "{ secret");
    expect(() => primarySpaceUri()).toThrow("not valid JSON");
  });
});
