import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import { sampleCreator, rightCreator, sampleDid, sampleSource } from "./samples.ts";

Deno.test("the ten sample identities are demo-01 to demo-10 and nothing else", () => {
  assertEquals(sampleDid(1), "did:web:demo-01.pds.opendatingprotocol.com");
  assertEquals(sampleDid(10), "did:web:demo-10.pds.opendatingprotocol.com");
  assertThrows(() => sampleDid(0));
  assertThrows(() => sampleDid(11));
  assertThrows(() => sampleDid(1.5));
});

Deno.test("only the allowlist makes a profile a sample, never the shape of its DID", () => {
  const looksLikeOne = "did:web:demo-07.pds.opendatingprotocol.com";
  // Not on the allowlist: an ordinary linked account, read with Cherishly's own client URI.
  assertEquals(sampleSource(null, looksLikeOne), { sample: false, purge: false });
  assertEquals(rightCreator(false, "https://cherishly.love"), true);
  assertEquals(rightCreator(false, "https://opendatingprotocol.com"), false);
  // On the allowlist, reading its own record: a sample, and its listing must name the operator.
  assertEquals(sampleSource(looksLikeOne, looksLikeOne), { sample: true, purge: false });
  assertEquals(rightCreator(true, "https://opendatingprotocol.com"), true);
  assertEquals(rightCreator(true, "https://cherishly.love"), false);
});

Deno.test("a sample whose link points at another identity is purged, not projected", () => {
  assertEquals(
    sampleSource("did:web:demo-03.pds.opendatingprotocol.com", "did:plc:someonesrealaccount"),
    { sample: false, purge: true },
  );
  assertEquals(
    sampleSource(
      "did:web:demo-03.pds.opendatingprotocol.com",
      "did:web:demo-04.pds.opendatingprotocol.com",
    ),
    { sample: false, purge: true },
  );
});

Deno.test("sample identities follow their settings and name the setting when it is unusable", () => {
  const set = (key: string, value: string | undefined) => value === undefined ? Deno.env.delete(key) : Deno.env.set(key, value);
  set("ODP_SAMPLE_DID_TEMPLATE", "did:web:sample-NN.pds.example.com");
  set("ODP_SAMPLE_CREATOR", "https://city-walks.example");
  try {
    assertEquals(sampleDid(3), "did:web:sample-03.pds.example.com");
    assertEquals(rightCreator(true, "https://city-walks.example"), true);
    assertEquals(rightCreator(true, "https://opendatingprotocol.com"), false);
    set("ODP_SAMPLE_DID_TEMPLATE", "did:web:fixed.example.com");
    assertThrows(() => sampleDid(3), Error, "ODP_SAMPLE_DID_TEMPLATE");
  } finally { set("ODP_SAMPLE_DID_TEMPLATE", undefined); set("ODP_SAMPLE_CREATOR", undefined); }
  assertEquals(sampleDid(3), "did:web:demo-03.pds.opendatingprotocol.com");
  assertThrows(() => sampleCreator({}), Error, "ODP_SAMPLE_CREATOR is not set");
});
