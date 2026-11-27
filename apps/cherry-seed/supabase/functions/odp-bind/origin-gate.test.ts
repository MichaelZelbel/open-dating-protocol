import { assertEquals } from "jsr:@std/assert@1.0.14";

// ODP_APP_ORIGIN is read per request, so setting it before the import is enough.
Deno.env.set("ODP_APP_ORIGIN", "http://localhost:3000");
const { handle } = await import("./index.ts");
const { handle: handleManaged } = await import("../odp-managed/index.ts");

const post = (origin: string | null) =>
  handle(new Request("http://fn/odp-bind", { method: "POST", headers: origin ? { origin } : {}, body: "{}" }));

Deno.test("the bind route accepts the app's loopback twins and the production origin, and refuses every other origin", async () => {
  for (const origin of ["http://localhost:3000", "http://127.0.0.1:3000", "https://cherishly.love"]) {
    const response = await post(origin);
    assertEquals(response.status, 401, origin); // past the origin gate, stopped at the missing sign-in
    assertEquals(response.headers.get("access-control-allow-origin"), origin);
  }
  for (const origin of ["http://localhost:3001", "http://evil.localhost:3000", "https://evil.example", null]) {
    const response = await post(origin);
    assertEquals(response.status, 403, String(origin));
    assertEquals(response.headers.get("access-control-allow-origin") === origin, false);
  }
});

Deno.test("the managed route echoes a loopback twin and keeps every other origin on production", async () => {
  const ask = (origin: string) => handleManaged(new Request("http://fn/odp-managed", { method: "OPTIONS", headers: { origin } }));
  assertEquals((await ask("http://127.0.0.1:3000")).headers.get("access-control-allow-origin"), "http://127.0.0.1:3000");
  assertEquals((await ask("https://evil.example")).headers.get("access-control-allow-origin"), "https://cherishly.love");
});
