// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ userId: "member-one", operations: [] as string[], pdsUrl: "https://pds.home.example",
  /** what the server answers instead of a session: the account is the member's own */
  own: null as { code: string; did: string } | null, status: 409,
  link: null as { did: string; space_uri: string | null } | null, account: null as unknown,
  /** accounts this browser holds a permission for */
  permitted: [] as string[], restored: [] as string[], revoked: [] as string[], load: [] as unknown[] }));
vi.mock("@atproto/oauth-client-browser", () => ({
  BrowserOAuthClient: { load: async (options: unknown) => { mocks.load.push(options); return {
    restore: async (did: string) => {
      mocks.restored.push(did);
      if (!mocks.permitted.includes(did)) throw new Error("The session was deleted by another process");
      return { did, fetchHandler: async (path: string) => Response.json({ path, did }),
        getTokenInfo: async () => ({ aud: "https://home.example/" }) };
    },
    init: async () => { throw new Error("init() would take the answer out of the address"); },
    revoke: async (did: string) => { mocks.revoked.push(did); },
  }; } },
}));
vi.mock("@/lib/cherishly/client", () => ({
  backendUrl: () => "https://backend.example",
  backendKey: () => "public-key",
  db: () => ({
    auth: { getUser: async () => ({ data: { user: { id: mocks.userId } }, error: null }),
      getSession: async () => ({ data: { session: { access_token: `login-of-${mocks.userId}` } } }) },
    functions: { invoke: async (_name: string, { body }: { body: { operation: string; handle?: boolean } }) => {
      mocks.operations.push(body.handle ? body.operation : `${body.operation}, the old way`);
      if (mocks.own) return { data: null, error: { context: Response.json(
        { ...mocks.own, error: "A sentence for the person" }, { status: mocks.status }) } };
      const did = `did:plc:${mocks.userId}`;
      return { data: { ok: true, did, handle: `handle-${mocks.operations.length}`, expiresIn: 600,
        spaceUri: `at:space/${did}/com.opendatingprotocol.datingSpace/profile`, pdsUrl: mocks.pdsUrl }, error: null };
    } },
    rpc: async (name: string) => ({ data: name === "my_odp_link" ? mocks.link : name === "my_odp_account" ? mocks.account : null, error: null }),
  }),
}));

import { dropPermission, forgetOpenAccount, restoreSpace } from "./auth";
import { accountShut, ACCOUNT_CHANGED } from "./own-account";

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

  describe("each call goes through the server", () => {
    type Sent = { url: string; method: string | undefined; handle: string | null; call: string | null; login: string | null };
    let sent: Sent[] = [];
    let status = 404;
    beforeEach(() => {
      forgetOpenAccount();
      Object.assign(mocks, { userId: "member-three", operations: [] });
      sent = [];
      status = 404;
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        const headers = new Headers(init.headers);
        sent.push({ url, method: init.method, handle: headers.get("x-account-handle"), call: headers.get("x-account-call"),
          login: headers.get("authorization") });
        return new Response("{}", { status });
      });
    });
    afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

    it("with the handle and the login, never at the home itself", async () => {
      const connection = await restoreSpace();
      expect(await connection?.home()).toBe("https://pds.home.example");
      expect(await connection?.space.getProfile(connection.did)).toBeNull();
      const place = new URLSearchParams({ space: connection!.space.config.spaceUri, repo: connection!.did,
        collection: "com.opendatingprotocol.profile", rkey: "self" });
      expect(sent).toEqual([{ url: "https://backend.example/functions/v1/odp-managed", method: "POST", handle: "handle-1",
        call: `com.atproto.space.getRecord?${place}`, login: "Bearer login-of-member-three" }]);
      expect(mocks.operations).toEqual(["owner-session"]);
    });

    it("with a new handle once the old one is about to run out, in the middle of a long save too", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const connection = await restoreSpace();
      vi.advanceTimersByTime(8 * 60_000);
      await connection!.space.getProfile(connection!.did);
      vi.advanceTimersByTime(60_001);
      await connection!.space.getProfile(connection!.did);
      expect(sent.map((item) => item.handle)).toEqual(["handle-1", "handle-2"]);
    });

    it("and asks anew when the server no longer takes the handle", async () => {
      const connection = await restoreSpace();
      status = 401;
      await expect(connection!.space.getProfile(connection!.did)).rejects.toThrow();
      status = 404;
      await connection!.space.getProfile(connection!.did);
      expect(sent.map((item) => item.handle)).toEqual(["handle-1", "handle-2"]);
    });

    it("but never for the account of whoever signed in here since", async () => {
      const connection = await restoreSpace();
      mocks.userId = "member-four";
      forgetOpenAccount();
      await expect(connection!.space.getProfile(connection!.did)).rejects.toThrow("Your profile is unavailable right now. Try again.");
      expect(sent).toEqual([]);
    });
  });
});

describe("a dating account of the member's own", () => {
  const DID = "did:plc:theirown";
  const OWN_SPACE = `at:space/${DID}/com.opendatingprotocol.datingSpace/profile`;
  beforeEach(() => {
    forgetOpenAccount();
    Object.assign(mocks, { userId: "member-own", operations: [], own: { code: "own_account", did: DID }, status: 409, link: null,
      account: null, permitted: [DID], restored: [], revoked: [] });
  });

  it("is opened with the permission this browser holds, never with one made by the server", async () => {
    const connection = await restoreSpace();
    expect(connection).toMatchObject({ did: DID, own: true, managed: false, ownerSpace: true });
    expect(connection?.space.config.spaceUri).toBe(OWN_SPACE);
    expect(await (await connection!.request("/xrpc/anything")).json()).toEqual({ path: "/xrpc/anything", did: DID });
    expect(await connection!.home()).toBe("https://home.example");
    await restoreSpace();
    // the server is not asked again each time
    expect(mocks.operations).toEqual(["owner-session"]);
  });

  it("stays shut without a permission, and says what the member can do", async () => {
    mocks.permitted = [];
    expect(await restoreSpace()).toBeNull();
    expect(accountShut("Try again later.")).toBe(
      "Cherishly needs your permission on this device first. Open Your account and choose Allow Cherishly.");
    mocks.permitted = [DID];
    expect(await restoreSpace()).not.toBeNull();
    expect(accountShut("Try again later.")).toBe("Try again later.");
  });

  it("never opens another account than the one their profile is linked to", async () => {
    mocks.link = { did: "did:plc:linked", space_uri: "at:space/did:plc:linked/com.opendatingprotocol.datingSpace/profile" };
    mocks.permitted = [DID, "did:plc:linked"];
    expect(await restoreSpace()).toBeNull();
    expect(mocks.restored).toEqual([]);
  });

  it("asks once more after the member chose their own password, and uses no permission until then", async () => {
    const told = vi.fn();
    window.addEventListener(ACCOUNT_CHANGED, told);
    mocks.own = { code: "own_password", did: DID };
    expect(await restoreSpace()).toBeNull();
    expect(mocks.restored).toEqual([]);
    expect(told).toHaveBeenCalledTimes(1);
    expect(accountShut("Try again later.")).toBe(
      "You chose your own password for your account. Allow Cherishly again to keep your profile and chats up to date.");
    // allowed again: the account counts as their own
    mocks.own = { code: "own_account", did: DID };
    forgetOpenAccount();
    expect(await restoreSpace()).toMatchObject({ did: DID, own: true });
    expect(accountShut("Try again later.")).toBe("Try again later.");
  });

  it("hears the server's words when their address has an account at the home already", async () => {
    mocks.own = { code: "address_taken", did: "" };
    expect(await restoreSpace()).toBeNull();
    expect(accountShut("Try again later.")).toBe("A sentence for the person");
    forgetOpenAccount();
    expect(accountShut("Try again later.")).toBe("Try again later.");
  });

  it("hears that the home takes no more requests for now, until the account opens again", async () => {
    Object.assign(mocks, { own: { code: "too_many_requests" }, status: 429 });
    expect(await restoreSpace()).toBeNull();
    expect(accountShut("Try again later.")).toBe("A sentence for the person");
    // the next try finds another reason, or none: the old sentence is gone
    Object.assign(mocks, { own: { code: "unavailable" }, status: 503 });
    expect(await restoreSpace()).toBeNull();
    expect(accountShut("Try again later.")).toBe("Try again later.");
    Object.assign(mocks, { own: { code: "too_many_requests" }, status: 429 });
    await restoreSpace();
    mocks.own = null;
    expect(await restoreSpace()).toMatchObject({ managed: true });
    expect(accountShut("Try again later.")).toBe("Try again later.");
  });

  it("makes no account for a login without one when the caller only looks", async () => {
    mocks.own = null;
    expect(await restoreSpace({ makeAccount: false })).toBeNull();
    expect(mocks.operations).toEqual([]);
    mocks.account = { did: "did:plc:member-own", state: "managed" };
    expect(await restoreSpace({ makeAccount: false })).toMatchObject({ managed: true, own: false });
  });

  it("is handed back to its home on signing out", async () => {
    await dropPermission(DID);
    expect(mocks.revoked).toEqual([DID]);
  });

  it("still opens a profile linked in the first months, from the shared Space", async () => {
    Object.assign(mocks, { own: { code: "unavailable", did: DID }, link: { did: DID, space_uri: null } });
    const connection = await restoreSpace();
    expect(connection).toMatchObject({ did: DID, own: false, managed: false, ownerSpace: false });
    expect(connection?.space.config.spaceUri).toContain("/main");
  });
});
