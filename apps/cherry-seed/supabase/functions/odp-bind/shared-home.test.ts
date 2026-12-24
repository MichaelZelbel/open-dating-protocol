import { assertEquals } from "jsr:@std/assert@1";
import { homeConfig } from "../_shared/homes.ts";
import { sharedSpaceEndpoints } from "./shared-home.ts";

const jwk = { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d", kid: "cherishly-home" };
const own = { id: "cherishly", name: "Own home", pdsUrl: "https://pds.cherishly.date",
  handleDomain: "pds.cherishly.date", backup: false, accountsUrl: "https://accounts.cherishly.date",
  spaceUri: "at:space/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/com.opendatingprotocol.datingSpace/main", appJwk: jwk };

Deno.test("the shared Space stays on the public home when another home is the primary", () => {
  const config = homeConfig(JSON.stringify({ primary: "cherishly", homes: [own] }));
  assertEquals(config.primary.id, "cherishly");
  const shared = sharedSpaceEndpoints(config);
  assertEquals(shared.id, "open-dating");
  assertEquals(shared.accounts, "https://accounts.opendatingprotocol.com");
  assertEquals(shared.pdsUrl, "https://pds.opendatingprotocol.com");
  assertEquals(shared.sharedSpace, "at:space/did:plc:d3dxmnets3bsqzyrkuja6alw/com.opendatingprotocol.datingSpace/main");
});

Deno.test("without ODP_HOMES the public home is both primary and shared Space home", () => {
  const config = homeConfig("");
  assertEquals(sharedSpaceEndpoints(config), config.primary.endpoints);
  assertEquals(sharedSpaceEndpoints(config).accounts, "https://accounts.opendatingprotocol.com");
});

Deno.test("a brand without a public home keeps its shared Space on the primary", () => {
  const config = homeConfig(JSON.stringify({ primary: "cherishly", homes: [own] }), {});
  assertEquals(config.homes.map((home) => home.id), ["cherishly"]);
  const shared = sharedSpaceEndpoints(config);
  assertEquals(shared.accounts, "https://accounts.cherishly.date");
  assertEquals(shared.pdsUrl, "https://pds.cherishly.date");
});
