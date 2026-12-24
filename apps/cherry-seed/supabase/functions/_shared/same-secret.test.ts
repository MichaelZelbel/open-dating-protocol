import { assertEquals } from "jsr:@std/assert";
import { oneOfSecrets, sameSecret } from "./same-secret.ts";

Deno.test("a secret matches only itself, and an empty or missing one never matches", async () => {
  assertEquals(await sameSecret("service-key", "service-key"), true);
  assertEquals(await sameSecret("service-key", "service-kez"), false);
  assertEquals(await sameSecret("service-key", "service-key "), false);
  assertEquals(await sameSecret("", ""), false);
  assertEquals(await sameSecret(undefined, undefined), false);
  assertEquals(await sameSecret(null, ""), false);
  assertEquals(await sameSecret("undefined", undefined), false);
  assertEquals(await sameSecret("x", undefined), false);
});

Deno.test(
  "one of several keys: the ones not set are skipped, none set lets nobody in",
  async () => {
    assertEquals(await oneOfSecrets("new-key", ["new-key", undefined]), true);
    assertEquals(await oneOfSecrets("old-key", ["new-key", "old-key"]), true);
    assertEquals(await oneOfSecrets(undefined, ["new-key", undefined]), false);
    assertEquals(await oneOfSecrets("", [undefined, ""]), false);
    assertEquals(await oneOfSecrets("anything", []), false);
  },
);
