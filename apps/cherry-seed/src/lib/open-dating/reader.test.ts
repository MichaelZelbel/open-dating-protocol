import { describe, expect, it, vi } from "vitest";
import { requireRecordIdentity, SpaceReader } from "./reader";

describe("Space record proof boundary", () => {
  const uri =
    "at:space/did:plc:authority/com.opendatingprotocol.datingSpace/main/did:plc:alice/com.opendatingprotocol.profile/self";
  it("rejects missing proof fields", () => {
    expect(() => requireRecordIdentity({}, uri)).toThrow("missing proof");
    expect(() => requireRecordIdentity({ uri }, uri)).toThrow("missing proof");
    expect(() => requireRecordIdentity({ cid: "bafy" }, uri)).toThrow("missing proof");
  });
  it("accepts the exact beta record identity", () => {
    expect(() => requireRecordIdentity({ uri, cid: "bafy" }, uri)).not.toThrow();
  });
  it("rejects another account's record", () => {
    expect(() =>
      requireRecordIdentity({ uri: uri.replace("alice", "bob"), cid: "bafy" }, uri),
    ).toThrow("another account");
  });
});

it("uses the beta Space on the wire and signs for its authority", async () => {
  const authority = "did:plc:abcdefghijklmnopqrstuvwx";
  const spaceUri = `at:space/${authority}/com.opendatingprotocol.datingSpace/main`;
  const pdsUrl = "https://home.test.invalid";
  const fetchHandler = vi.fn(async () => Response.json({ token: "delegated" }));
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ credential: "fixture" }))
    .mockResolvedValueOnce(Response.json({ repos: [{ repo: authority }] }));
  vi.stubGlobal("fetch", fetch);
  try {
    const reader = await SpaceReader.authorize(
      { spaceUri, pdsUrl },
      { did: authority, fetchHandler },
    );
    expect(fetchHandler).toHaveBeenCalledWith(
      `/xrpc/com.atproto.space.getDelegationToken?${new URLSearchParams({ space: spaceUri })}`,
    );
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).space).toBe(spaceUri);
    await expect(reader.listWriters()).resolves.toEqual([authority]);
    expect(new URL(String(fetch.mock.calls[1]?.[0])).searchParams.get("space")).toBe(spaceUri);
    const headers = new Headers(fetch.mock.calls[1]?.[1]?.headers);
    expect(headers.get("atproto-space-audience")).toBe(authority);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("accepts only the exact alpha alias for a beta listing's profile target", async () => {
  const { validateListingTarget } = await import("./schema");
  const coordinates = [
    "did:plc:authority",
    "com.opendatingprotocol.datingSpace",
    "main",
    "did:plc:author",
    "com.opendatingprotocol.profile",
    "self",
  ];
  const expected = `at:space/${coordinates.join("/")}`;
  const legacy = ([authority, ...path]: string[]) =>
    ["at:", "", authority, "space", ...path].join("/");
  expect(() => validateListingTarget({ profile: legacy(coordinates) }, expected)).not.toThrow();
  for (const index of coordinates.keys()) {
    const wrong = coordinates.map((value, position) => (position === index ? `${value}x` : value));
    expect(() => validateListingTarget({ profile: legacy(wrong) }, expected)).toThrow(
      "Open Dating listing points to another profile",
    );
  }
  expect(() => validateListingTarget({ profile: legacy(coordinates) + "\n" }, expected)).toThrow(
    "Open Dating listing points to another profile",
  );
});
