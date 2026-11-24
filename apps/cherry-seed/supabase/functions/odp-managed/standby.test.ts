import { assertEquals, assertRejects } from "jsr:@std/assert@1.0.14";
import { isStandbyClient, newKeyPair, open, seal, stable } from "./standby.ts";

Deno.test("a sealed record opens only with the right key and the right context", async () => {
  const mine = await newKeyPair();
  const other = await newKeyPair();
  const sealed = await seal(mine.publicJwk, new TextEncoder().encode("private words"), "did:plc:x/intimate");
  assertEquals(new TextDecoder().decode(await open(mine.privateJwk, sealed, "did:plc:x/intimate")), "private words");
  assertEquals(JSON.stringify(sealed).includes("private words"), false, "the standby sees only ciphertext");
  await assertRejects(() => open(other.privateJwk, sealed, "did:plc:x/intimate"));
  await assertRejects(() => open(mine.privateJwk, sealed, "did:plc:y/intimate"), Error, "different context");
});

Deno.test("canonical JSON matches the standby's digest function", () => {
  assertEquals(stable({ b: [2, { d: 1, c: "x" }], a: null }), '{"a":null,"b":[2,{"c":"x","d":1}]}');
});

Deno.test("a standby reader is told apart from the apps a member chose", () => {
  assertEquals(isStandbyClient("https://accounts.example.com/v1/standby/client-metadata.json"), true);
  assertEquals(isStandbyClient("https://accounts.example.com/v1/apps/cherishly/client-metadata.json"), false);
});
