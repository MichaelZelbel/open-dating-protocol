import { assertEquals, assertThrows } from "jsr:@std/assert";
import { homeById, homeConfig, publicHome } from "./homes.ts";

const jwk = { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d", kid: "cherishly-home" };
const cherishly = { id: "cherishly", name: "Cherishly's own home", pdsUrl: "https://pds.cherishly.date",
  handleDomain: "pds.cherishly.date", backup: false, accountsUrl: "https://accounts.cherishly.date",
  spaceUri: "at:space/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/com.opendatingprotocol.datingSpace/main", appJwk: jwk };

Deno.test("without configuration the public home is the primary and there is no backup", () => {
  const config = homeConfig("");
  assertEquals(config.primary.id, publicHome()!.id);
  // the only home cannot back itself up
  assertEquals(config.defaultBackup, null);
  assertEquals(config.backups.map((home) => home.id), [publicHome()!.id]);
});

Deno.test("a configured primary and backup list; the public home stays known", () => {
  const config = homeConfig(JSON.stringify({ primary: "cherishly", defaultBackup: "open-dating", homes: [cherishly] }));
  assertEquals(config.primary.id, "cherishly");
  assertEquals(config.defaultBackup?.id, "open-dating");
  assertEquals(config.backups.map((home) => home.id), ["open-dating"]);
  assertEquals(homeById(config, undefined).id, "open-dating");
  assertEquals(homeById(config, "cherishly").pdsUrl, "https://pds.cherishly.date");
});

Deno.test("a home carries every address the server needs, none borrowed from the public home", () => {
  const home = homeConfig(JSON.stringify({ primary: "cherishly", homes: [cherishly] })).primary;
  assertEquals(home.endpoints.pdsUrl, "https://pds.cherishly.date");
  assertEquals(home.endpoints.accounts, "https://accounts.cherishly.date");
  assertEquals(home.endpoints.clientId, "https://accounts.cherishly.date/v1/apps/cherishly/client-metadata.json");
  assertEquals(home.endpoints.sharedSpace, cherishly.spaceUri);
  assertEquals(home.endpoints.appJwk?.kid, "cherishly-home");
});

Deno.test("an alpha admission address resolves to the same beta Space", () => {
  const spaceUri = ["at:", "", "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", "space", "com.opendatingprotocol.datingSpace", "main"].join("/");
  const config = homeConfig(JSON.stringify({ primary: "cherishly", homes: [{ ...cherishly, spaceUri }] }));
  assertEquals(config.primary.endpoints.sharedSpace, cherishly.spaceUri);
});

Deno.test("admission rejects malformed beta keys", () => {
  for (const skey of [".", "..", "key ", "key\n", "key?query", "x".repeat(513)]) {
    const spaceUri = cherishly.spaceUri.replace(/main$/, skey);
    assertThrows(() => homeConfig(JSON.stringify({ primary: "cherishly", homes: [{ ...cherishly, spaceUri }] })),
      Error, "admission Space");
  }
});

Deno.test("a backup on the primary home itself is never assigned", () => {
  const config = homeConfig(JSON.stringify({ primary: "cherishly", defaultBackup: "cherishly",
    homes: [{ ...cherishly, backup: true }] }));
  assertEquals(config.defaultBackup, null);
});

Deno.test("bad configuration is refused", () => {
  assertThrows(() => homeConfig(JSON.stringify({ primary: "nowhere", homes: [] })));
  assertThrows(() => homeConfig(JSON.stringify({ primary: "cherishly", defaultBackup: "cherishly", homes: [cherishly] })), Error, "not offered");
  assertThrows(() => homeConfig(JSON.stringify({ primary: "cherishly", homes: [{ ...cherishly, pdsUrl: "http://x.example.com" }] })));
  assertThrows(() => homeConfig(JSON.stringify({ primary: "cherishly", homes: [cherishly, cherishly] })));
  assertThrows(() => homeConfig(JSON.stringify({ primary: "cherishly", homes: [{ ...cherishly, accountsUrl: undefined }] })), Error, "account service");
  assertThrows(() => homeConfig(JSON.stringify({ primary: "cherishly", homes: [{ ...cherishly, appJwk: undefined }] })), Error, "app key");
  assertThrows(() => homeConfig(JSON.stringify({ primary: "cherishly", homes: [{ ...cherishly, spaceUri: "at://nope" }] })), Error, "admission Space");
  assertThrows(() => homeConfig(JSON.stringify({ primary: "cherishly", homes: [{ ...cherishly, appId: "other" }] })), Error, "app id");
  assertThrows(() => homeById(homeConfig(""), "gone"));
});

Deno.test("two requests on different homes never see each other's addresses", async () => {
  const { currentHome, withHome, publicEndpoints, canonicalPolicy } = await import("./owner-spaces.ts");
  const config = homeConfig(JSON.stringify({ primary: "cherishly", homes: [cherishly] }));
  const seen: string[] = [];
  const request = (endpoints: NonNullable<ReturnType<typeof publicEndpoints>>, delay: number) => withHome(endpoints, async () => {
    await new Promise((resolve) => setTimeout(resolve, delay));
    seen.push(`${currentHome().pdsUrl} ${canonicalPolicy().allowedApps[0]}`);
  });
  await Promise.all([request(config.primary.endpoints, 20), request(publicEndpoints()!, 1)]);
  assertEquals(seen.sort(), [
    "https://pds.cherishly.date https://accounts.cherishly.date/v1/apps/cherishly/client-metadata.json",
    "https://pds.opendatingprotocol.com https://accounts.opendatingprotocol.com/v1/apps/cherishly/client-metadata.json",
  ].sort());
  assertEquals(currentHome().pdsUrl, publicEndpoints()!.pdsUrl, "outside any request, the public home is meant");
});

function withAppId<T>(id: string | undefined, run: () => T): T {
  const before = Deno.env.get("ODP_APP_ID");
  if (id === undefined) Deno.env.delete("ODP_APP_ID"); else Deno.env.set("ODP_APP_ID", id);
  try { return run(); } finally { if (before === undefined) Deno.env.delete("ODP_APP_ID"); else Deno.env.set("ODP_APP_ID", before); }
}

Deno.test("a configured app id builds its own client id and refuses another app's id", () => {
  withAppId("city-walks", () => {
    const config = homeConfig(JSON.stringify({ primary: "cherishly", homes: [cherishly] }));
    assertEquals(config.primary.endpoints.clientId, "https://accounts.cherishly.date/v1/apps/city-walks/client-metadata.json");
    assertEquals(config.primary.endpoints.appId, "city-walks");
    assertEquals(config.homes.find((home) => home.id === "open-dating")?.endpoints.clientId,
      "https://accounts.opendatingprotocol.com/v1/apps/city-walks/client-metadata.json");
    assertThrows(() => homeConfig(JSON.stringify({ primary: "cherishly", homes: [{ ...cherishly, appId: "cherishly" }] })),
      Error, 'must be "city-walks"');
  });
});

Deno.test("without brand defaults and no home list, the missing setting is named", () => {
  assertThrows(() => homeConfig("", {}), Error, "ODP_HOMES is not set");
});
