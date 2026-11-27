import { assertEquals } from "jsr:@std/assert";
import { acceptedOrigin, ownAppOrigins } from "./origins.ts";

const PRODUCTION = "https://cherishly.love";

Deno.test("a loopback app address is accepted at localhost and at 127.0.0.1, with its own port", () => {
  for (const configured of ["http://localhost:3000", "http://127.0.0.1:3000"]) {
    const own = ownAppOrigins(configured);
    assertEquals(acceptedOrigin("http://localhost:3000", PRODUCTION, own), "http://localhost:3000");
    assertEquals(acceptedOrigin("http://127.0.0.1:3000", PRODUCTION, own), "http://127.0.0.1:3000");
    assertEquals(acceptedOrigin("http://localhost:3001", PRODUCTION, own), null);
    assertEquals(acceptedOrigin("http://evil.localhost:3000", PRODUCTION, own), null);
    assertEquals(acceptedOrigin("https://localhost:3000", PRODUCTION, own), null);
  }
});

Deno.test("the production origin stays accepted, any other origin is refused, and no setting adds nothing", () => {
  const own = ownAppOrigins("http://localhost:3000");
  assertEquals(acceptedOrigin(PRODUCTION, PRODUCTION, own), PRODUCTION);
  assertEquals(acceptedOrigin("https://example.org", PRODUCTION, own), null);
  assertEquals(acceptedOrigin(null, PRODUCTION, own), null);
  const before = Deno.env.get("ODP_APP_ORIGIN");
  Deno.env.delete("ODP_APP_ORIGIN");
  try { assertEquals(ownAppOrigins(), []); } finally { if (before !== undefined) Deno.env.set("ODP_APP_ORIGIN", before); }
  assertEquals(acceptedOrigin("http://localhost:3000", PRODUCTION, []), null);
});

Deno.test("a public https app address is accepted as itself and gets no loopback twin", () => {
  assertEquals(ownAppOrigins("https://dates.example"), ["https://dates.example"]);
});
