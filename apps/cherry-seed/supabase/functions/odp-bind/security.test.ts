import { assertEquals, assertRejects, assertThrows } from "jsr:@std/assert@1.0.14";
import { assertPublicDns, safeRemoteBase } from "./security.ts";

Deno.test("rejects private or redirected AT endpoints", () => {
  for (const target of [
    "http://example.com/", "https://127.0.0.1/", "https://localhost/",
    "https://192.168.1.2/", "https://foo.internal/", "https://example.com:8443/",
    "https://example.com/private", "https://user@example.com/",
  ]) assertThrows(() => safeRemoteBase(target));
  assertEquals(safeRemoteBase("https://pds.opendatingprotocol.com/").origin, "https://pds.opendatingprotocol.com");
});

Deno.test("rejects private DNS answers even when public answers are also present", async () => {
  await assertRejects(() => assertPublicDns("pds.example.com", async (_host, type) =>
    type === "A" ? ["104.16.0.1", "10.0.0.7"] : []));
  await assertRejects(() => assertPublicDns("pds.example.com", async (_host, type) =>
    type === "AAAA" ? ["fc00::1"] : []));
  await assertPublicDns("pds.example.com", async (_host, type) =>
    type === "A" ? ["104.16.0.1"] : []);
});

Deno.test("lab mode relaxes the private-address checks only on a closed lab, never beside a real project", async () => {
  const { labMode, safeRemoteBase, plcDirectory, assertPublicDns } = await import("./security.ts");
  const saved = ["ODP_LAB_MODE", "SUPABASE_URL", "ODP_PLC_URL"].map((name) => [name, Deno.env.get(name)] as const);
  try {
    Deno.env.delete("ODP_LAB_MODE");
    assertThrows(() => safeRemoteBase("https://pds-b.odp.test"));
    assertThrows(() => safeRemoteBase("https://pds.demo.localhost:9443"));
    assertThrows(() => safeRemoteBase("https://pds.example.com:9443"));
    assertEquals(plcDirectory(), "https://plc.directory");
    Deno.env.set("ODP_LAB_MODE", "true");
    Deno.env.set("SUPABASE_URL", "https://supabase.test");
    Deno.env.set("ODP_PLC_URL", "http://plc:3000/");
    assertEquals(labMode(), true);
    assertEquals(safeRemoteBase("https://pds-b.odp.test").origin, "https://pds-b.odp.test");
    assertThrows(() => safeRemoteBase("http://pds-b.odp.test"));
    // The lab home's own address carries its published port.
    assertEquals(safeRemoteBase("https://pds.demo.localhost:9443").origin, "https://pds.demo.localhost:9443");
    assertThrows(() => safeRemoteBase("https://pds.demo.localhost:9443/x"));
    assertEquals(plcDirectory(), "http://plc:3000");
    await assertPublicDns("pds-b.odp.test", () => Promise.resolve(["10.0.0.5"]));
    for (const url of ["https://abcdefgh.supabase.co", "https://db.example.com", "", "not a url"]) {
      Deno.env.set("SUPABASE_URL", url);
      assertThrows(() => labMode(), Error, "closed lab");
    }
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
});
