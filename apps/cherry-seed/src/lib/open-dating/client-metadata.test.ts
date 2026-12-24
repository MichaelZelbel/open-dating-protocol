import { afterEach, describe, expect, it, vi } from "vitest";
import { accountScope, clientMetadata, labClientMetadata } from "./client-metadata";
import { appId, appName, primarySpaceUri } from "./server-settings";

// The one list of what a member is asked for: their own profile, chat and intimate Spaces, and nothing
// else. A word added here is a word more on the page where they say yes.
const OWN_SPACES = [
  "atproto",
  "blob?accept=image/*&accept=video/*",
  "space:com.opendatingprotocol.datingSpace?skey=profile" +
    "&collection=com.opendatingprotocol.profile&collection=com.opendatingprotocol.listing" +
    "&manage=create&manage=update",
  "space:com.opendatingprotocol.chatSpace?skey=chats" +
    "&collection=com.opendatingprotocol.chat&collection=com.opendatingprotocol.chatMessage" +
    "&action=read&action=create&action=update&manage=create&manage=update&manage=delete",
  "space:com.opendatingprotocol.intimateSpace?collection=com.opendatingprotocol.intimateProfile" +
    "&manage=create&manage=delete",
];
// Only for a profile that is still in the shared Space of the first months.
const SHARED_SPACE =
  "space:com.opendatingprotocol.datingSpace?authority=did:plc:d3dxmnets3bsqzyrkuja6alw&skey=main" +
  "&collection=com.opendatingprotocol.profile&collection=com.opendatingprotocol.listing" +
  "&action=read&action=update&action=delete";

const today = {
  client_id: "https://cherishly.love/odp-client-metadata.json",
  client_name: "Cherishly",
  client_uri: "https://cherishly.love",
  redirect_uris: ["https://cherishly.love/open-dating"],
  scope: [...OWN_SPACES, SHARED_SPACE].join(" "),
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
  application_type: "web",
  dpop_bound_access_tokens: true,
};

afterEach(() => vi.unstubAllEnvs());

describe("what a member is asked to allow", () => {
  it("is their own profile, chat and intimate Spaces, and the pictures, and nothing else", () => {
    expect(accountScope().split(" ")).toEqual(OWN_SPACES);
  });

  it("adds the shared Space only for a profile that is still there", () => {
    expect(accountScope(primarySpaceUri()).split(" ")).toEqual([...OWN_SPACES, SHARED_SPACE]);
    expect(accountScope(null)).toBe(accountScope());
  });

  it("never reaches a Space of anyone else, another kind of record or the account itself", () => {
    const wide =
      /authority=\*|\bcollection=\*|(^| )(repo|rpc|account|identity|transition|include):|space:\*/;
    expect(accountScope(primarySpaceUri())).not.toMatch(wide);
    for (const permission of accountScope()
      .split(" ")
      .filter((item) => item.startsWith("space:"))) {
      expect(permission).toContain("collection=");
      expect(permission).not.toContain("authority=");
    }
  });

  it("is the same list for the lab, carried in the name of its client", () => {
    const document = clientMetadata("http://127.0.0.1:8080", "Lab", primarySpaceUri());
    const lab = labClientMetadata("http://127.0.0.1:8080", "Lab", primarySpaceUri());
    expect(lab.scope).toBe(document.scope);
    const name = new URL(lab.client_id);
    expect(name.origin).toBe("http://localhost");
    expect(name.searchParams.get("scope")).toBe(document.scope);
    expect(name.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:8080/open-dating");
  });
});

describe("client metadata", () => {
  it("is exactly today's document for cherishly.love with no setting", () => {
    const metadata = clientMetadata("https://cherishly.love", appName(), primarySpaceUri());
    expect(metadata).toEqual(today);
    expect(Object.keys(metadata)).toEqual(Object.keys(today));
    expect(appId()).toBe("cherishly");
  });

  it.each([
    "at:space/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/com.opendatingprotocol.datingSpace/main",
    [
      "at:",
      "",
      "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
      "space",
      "com.opendatingprotocol.datingSpace",
      "main",
    ].join("/"),
  ])("names another site, app and home configured with %s", (spaceUri) => {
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
            spaceUri,
          },
        ],
      }),
    );
    const canonical = primarySpaceUri();
    expect(canonical).toBe(
      "at:space/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/com.opendatingprotocol.datingSpace/main",
    );
    const metadata = clientMetadata("https://city-walks.example", appName(), canonical);
    expect(metadata.client_id).toBe("https://city-walks.example/odp-client-metadata.json");
    expect(metadata.client_name).toBe("City Walks");
    expect(metadata.redirect_uris).toEqual(["https://city-walks.example/open-dating"]);
    expect(metadata.scope).toContain("authority=did:plc:aaaaaaaaaaaaaaaaaaaaaaaa&skey=main");
    expect(JSON.stringify(metadata)).not.toContain("secret");
    expect(appId()).toBe("city-walks");
  });

  it.each([".", "..", "key ", "key\n", "key?query", "x".repeat(513)])(
    "rejects malformed admission key %j",
    (skey) => {
      vi.stubEnv(
        "ODP_HOMES",
        JSON.stringify({
          primary: "walks",
          homes: [
            {
              id: "walks",
              spaceUri: `at:space/did:plc:authority/com.opendatingprotocol.datingSpace/${skey}`,
            },
          ],
        }),
      );
      expect(() => primarySpaceUri()).toThrow("Invalid Open Dating Protocol Space URI");
    },
  );

  it("serves the brand Space when the primary is the public home", () => {
    const brandSpace = primarySpaceUri();
    vi.stubEnv(
      "ODP_HOMES",
      JSON.stringify({ primary: "open-dating", homes: [{ id: "other", spaceUri: "at://x" }] }),
    );
    expect(primarySpaceUri()).toBe(brandSpace);
    vi.stubEnv("ODP_HOMES", JSON.stringify({ homes: [{ id: "open-dating", name: "Public" }] }));
    expect(primarySpaceUri()).toBe(brandSpace);
  });

  it("refuses a primary home that ODP_HOMES does not describe, never the brand Space", () => {
    vi.stubEnv(
      "ODP_HOMES",
      JSON.stringify({ primary: "typo", homes: [{ id: "walks", spaceUri: "at://x" }] }),
    );
    expect(() => primarySpaceUri()).toThrow("names no primary home");
    vi.stubEnv("ODP_HOMES", "{ secret");
    expect(() => primarySpaceUri()).toThrow("not valid JSON");
  });
});
