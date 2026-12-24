import { assertEquals, assertRejects, assertThrows } from "jsr:@std/assert@1.0.14";
import { assertPublicDns, ipv6Groups, publicAddress, publicIp, safeRemoteBase } from "./security.ts";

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

Deno.test("an IPv6 address that carries a private IPv4 address inside it is private", () => {
  for (const ip of [
    // NAT64, well-known prefix, with a private IPv4 inside (hex and dotted)
    "64:ff9b::a00:1",
    "64:ff9b::7f00:1",
    "64:ff9b::192.168.0.1",
    "64:ff9b::a9fe:a9fe",
    "64:ff9b:0:0:0:0:ac10:1",
    // NAT64, local-use prefix: never public, whatever it carries
    "64:ff9b:1::6810:1",
    "64:ff9b:1:abcd::1",
    // 6to4 with a private IPv4 inside
    "2002:a00:1::1",
    "2002:c0a8:101::",
    "2002:7f00:1::1",
    "2002:a9fe:a9fe::1",
    "2002:6440:1::1",
    // loopback, unspecified, mapped and compatible, in every spelling
    "::1",
    "0:0:0:0:0:0:0:1",
    "::",
    "::ffff:10.0.0.1",
    "::ffff:104.16.0.1",
    "::ffff:6810:1",
    "::10.0.0.1",
    // link-local, site-local, unique-local, multicast, Teredo, documentation, discard
    "fe80::1",
    "fec0::1",
    "fc00::1",
    "fd12:3456::1",
    "ff02::1",
    "2001:0:4136:e378::1",
    "2001:db8::1",
    "100::1",
    // not addresses at all
    "",
    "1::2::3",
    "1:2:3:4:5:6:7:8:9",
    "12345::",
    "fe80::1%eth0",
    "[::1]",
    "::ffff:999.0.0.1",
  ])
    assertEquals(publicIp(ip), false, ip);
});

Deno.test("of 192.0.0.0/16 only the protocol and documentation blocks are private", () => {
  // i0.wp.com and Gravatar live in the rest of it
  for (const ip of ["192.0.77.2", "192.0.80.1", "192.0.1.1", "192.0.3.1", "192.0.255.255", "64:ff9b::192.0.77.2"])
    assertEquals(publicIp(ip), true, ip);
  for (const ip of ["192.0.0.1", "192.0.0.170", "192.0.2.1", "192.0.2.255", "64:ff9b::192.0.2.1"])
    assertEquals(publicIp(ip), false, ip);
});

Deno.test("public addresses pass, NAT64 and 6to4 with a public IPv4 inside them included", () => {
  for (const ip of [
    "104.16.0.1",
    "2606:4700::6810:84e5",
    "2a00:1450:4001:82a::200e",
    "64:ff9b::6810:1",
    "64:ff9b::104.16.0.1",
    "2002:6810:1::1",
    "2001:4860:4860::8888",
  ])
    assertEquals(publicIp(ip), true, ip);
  assertEquals(ipv6Groups("64:ff9b::192.168.0.1"), [0x64, 0xff9b, 0, 0, 0, 0, 0xc0a8, 1]);
  assertEquals(ipv6Groups("1::"), [1, 0, 0, 0, 0, 0, 0, 0]);
});

Deno.test(
  "the address to connect to is a checked one: its first IPv4 address, else its first IPv6",
  async () => {
    assertEquals(
      await publicAddress("media.example.com", async (_host, type) =>
        type === "A" ? ["104.16.0.1", "104.16.0.2"] : ["2606:4700::1"],
      ),
      "104.16.0.1",
    );
    assertEquals(
      await publicAddress("media.example.com", async (_host, type) =>
        type === "AAAA" ? ["2606:4700::1"] : [],
      ),
      "2606:4700::1",
    );
    await assertRejects(() =>
      publicAddress("media.example.com", async (_host, type) =>
        type === "AAAA" ? ["64:ff9b::a00:1"] : ["104.16.0.1"],
      ),
    );
    await assertRejects(() => publicAddress("media.example.com", async () => []));
  },
);
