import { assertEquals, assertThrows } from "jsr:@std/assert";
import { appId, appName, setting, settingOrBrand, webhookToken } from "./settings.ts";

function withEnv(values: Record<string, string | undefined>, run: () => void) {
  const before = Object.fromEntries(Object.keys(values).map((key) => [key, Deno.env.get(key)]));
  const apply = (next: Record<string, string | undefined>) =>
    Object.entries(next).forEach(([key, value]) => value === undefined ? Deno.env.delete(key) : Deno.env.set(key, value));
  apply(values);
  try { run(); } finally { apply(before); }
}

Deno.test("the new name wins, then the old name, and empty counts as unset", () => {
  withEnv({ ODP_WEBHOOK_TOKEN: "new", ODP_CHERISHLY_WEBHOOK_TOKEN: "old" }, () => assertEquals(webhookToken(), "new"));
  withEnv({ ODP_WEBHOOK_TOKEN: undefined, ODP_CHERISHLY_WEBHOOK_TOKEN: "old" }, () => assertEquals(webhookToken(), "old"));
  withEnv({ ODP_WEBHOOK_TOKEN: "  ", ODP_CHERISHLY_WEBHOOK_TOKEN: "old" }, () => assertEquals(webhookToken(), "old"));
  withEnv({ ODP_WEBHOOK_TOKEN: undefined, ODP_CHERISHLY_WEBHOOK_TOKEN: undefined }, () => assertEquals(webhookToken(), undefined));
});

Deno.test("a missing setting with no brand value names the setting", () => {
  withEnv({ ODP_APP_ID: undefined }, () => {
    assertThrows(() => appId({}), Error, "ODP_APP_ID is not set");
    assertEquals(appId({ appId: "cherishly" }), "cherishly");
    assertEquals(settingOrBrand("ODP_APP_ID", "fallback"), "fallback");
  });
  withEnv({ ODP_APP_ID: "city-walks" }, () => assertEquals(appId({ appId: "cherishly" }), "city-walks"));
});

Deno.test("the app's name is the setting, then the brand's, and never missing", () => {
  withEnv({ ODP_APP_NAME: undefined }, () => {
    assertEquals([appName({ appName: "Cherishly" }), appName({})], ["Cherishly", "this app"]);
  });
  withEnv({ ODP_APP_NAME: "City Walks" }, () => assertEquals(appName({ appName: "Cherishly" }), "City Walks"));
});

Deno.test("an app id is a lowercase word", () => {
  for (const bad of ["Ab", "a", "1abc", "city walks", "a".repeat(42)])
    withEnv({ ODP_APP_ID: bad }, () => assertThrows(() => appId({}), Error, "ODP_APP_ID"));
  withEnv({ ODP_APP_ID: "world-hangouts" }, () => assertEquals(setting("ODP_APP_ID"), "world-hangouts"));
});
