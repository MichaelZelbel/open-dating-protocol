// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ userId: "member-one", operations: [] as string[], pdsUrl: undefined as string | undefined }));
const token = ["eyJhbGciOiJub25lIn0", btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })), "signature"].join(".");
vi.mock("@/lib/cherishly/client", () => ({
  db: () => ({
    auth: { getUser: async () => ({ data: { user: { id: mocks.userId } }, error: null }) },
    functions: { invoke: async (_name: string, { body }: { body: { operation: string } }) => {
      mocks.operations.push(body.operation);
      const did = `did:plc:${mocks.userId}`;
      return { data: { ok: true, did, accessJwt: token, spaceUri: `at://${did}/space/com.opendatingprotocol.datingSpace/profile`,
        ...(mocks.pdsUrl ? { pdsUrl: mocks.pdsUrl } : {}) }, error: null };
    } },
    rpc: async () => ({ data: null, error: null }),
  }),
}));

import { restoreSpace } from "./auth";

describe("managed portable session", () => {
  it("reuses a PDS session for repeated gallery actions and never crosses Cherishly users", async () => {
    const first = await restoreSpace();
    const again = await restoreSpace();
    expect(first?.did).toBe("did:plc:member-one");
    expect(first?.ownerSpace).toBe(true);
    expect(again?.did).toBe(first?.did);
    expect(mocks.operations).toEqual(["owner-session"]);
    mocks.userId = "member-two";
    const other = await restoreSpace();
    expect(other?.did).toBe("did:plc:member-two");
    expect(mocks.operations).toEqual(["owner-session", "owner-session"]);
  });

  it("talks to the member's own home when the server names one", async () => {
    const seen: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => { seen.push(String(input)); return new Response("{}", { status: 404 }); }) as typeof fetch;
    try {
      mocks.userId = "member-three";
      mocks.pdsUrl = "https://pds.cherishly.date";
      const home = await restoreSpace();
      await home?.space.getProfile(home.did);
      expect(seen[0]).toMatch(/^https:\/\/pds\.cherishly\.date\/xrpc\/com\.atproto\.space\.getRecord\?/);
    } finally { globalThis.fetch = realFetch; mocks.pdsUrl = undefined; }
  });
});
