import { assertEquals } from "jsr:@std/assert@1";
import { appOriginOf, isOwnListing, PRODUCTION_ORIGIN } from "./app-origin.ts";
import { ownOrigin } from "./origins.ts";

Deno.test("Cherishly signs its listings with one address, whatever its settings name", () => {
  for (const configured of [undefined, "", "https://preview.example.org", "http://localhost:3000"])
    assertEquals(appOriginOf("cherishly", configured), "https://cherishly.love");
});

Deno.test("any other app signs with the address in its setting, written in one way", () => {
  for (const [configured, origin] of [
    ["https://walks.example.org", "https://walks.example.org"],
    [" https://Walks.example.org/ ", "https://walks.example.org"],
    ["https://walks.example.org:443/start", "https://walks.example.org"],
    // a page can be opened at both of these: the setting decides, never the address bar
    ["http://127.0.0.1:3000", "http://127.0.0.1:3000"],
    ["http://localhost:3000", "http://localhost:3000"],
    // without a usable setting it stays as it was
    [undefined, PRODUCTION_ORIGIN],
    ["walks", PRODUCTION_ORIGIN],
    ["data:text/plain,walks", PRODUCTION_ORIGIN],
  ] as const) {
    assertEquals(appOriginOf("walks", configured), origin, String(configured));
    assertEquals(appOriginOf(undefined, configured), origin, String(configured));
  }
});

Deno.test("the functions read the app's id and address from their settings", () => {
  const before = ["ODP_APP_ID", "ODP_APP_ORIGIN"].map(
    (name) => [name, Deno.env.get(name)] as const,
  );
  try {
    Deno.env.set("ODP_APP_ORIGIN", "http://127.0.0.1:3000");
    Deno.env.delete("ODP_APP_ID");
    assertEquals(ownOrigin({ appId: "cherishly" }), PRODUCTION_ORIGIN);
    Deno.env.set("ODP_APP_ID", "walks");
    assertEquals(ownOrigin({ appId: "cherishly" }), "http://127.0.0.1:3000");
    assertEquals(ownOrigin({}), "http://127.0.0.1:3000");
  } finally {
    for (const [name, value] of before)
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
  }
});

Deno.test(
  "a listing signed the old way is this app's own only when its database links to it",
  () => {
    const app = "https://walks.example.org";
    assertEquals(isOwnListing(app, app, false), true);
    assertEquals(isOwnListing(PRODUCTION_ORIGIN, app, false), false);
    assertEquals(isOwnListing(PRODUCTION_ORIGIN, app, true), true);
    assertEquals(isOwnListing("https://other.example.org", app, true), false);
    assertEquals(isOwnListing(undefined, app, true), false);
    assertEquals(isOwnListing(app, PRODUCTION_ORIGIN, true), false);
  },
);
