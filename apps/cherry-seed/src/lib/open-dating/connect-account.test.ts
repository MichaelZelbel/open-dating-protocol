// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const LOGIN = "login-one";
const US = "https://accounts.home.example/apps/cherishly";
const OTHER = "https://accounts.home.example/apps/standby";

const world = vi.hoisted(() => ({
  asked: [] as { place: string; options: { state?: string; scope?: string } }[],
  /** places the sign-in library can find a home for */
  found: [] as string[],
  refusal: null as Error | null,
  returned: null as unknown,
  state: "login-one" as string | null,
  home: {} as Record<string, unknown>,
  toHome: [] as { call: string; body?: unknown }[],
  server: null as unknown,
  toServer: [] as unknown[],
  signedOut: 0,
  link: null as { did: string; space_uri: string | null } | null,
}));

vi.mock("@atproto/oauth-client-browser", () => ({
  OAuthResponseError: class OAuthResponseError extends Error {},
  BrowserOAuthClient: {
    load: async () => ({
      clientMetadata: { scope: "the whole list" },
      authorize: async (place: string, options: { state?: string; scope?: string }) => {
        world.asked.push({ place, options });
        if (world.refusal) throw world.refusal;
        if (!world.found.includes(place)) throw new TypeError("Failed to fetch");
        return new URL("#at-the-home", window.location.href);
      },
      initCallback: async () => {
        if (world.returned instanceof Error) throw world.returned;
        return {
          state: world.state,
          session: {
            did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
            signOut: async () => void world.signedOut++,
            fetchHandler: async (path: string, init?: RequestInit) => {
              const call = new URL(path, "https://home.example").pathname.split(".").pop() ?? "";
              world.toHome.push({
                call,
                ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
              });
              const answer = world.home[call];
              if (answer instanceof Error) throw answer;
              return answer instanceof Response ? answer.clone() : Response.json(answer ?? {});
            },
          },
        };
      },
    }),
  },
}));
vi.mock("@/lib/cherishly/client", () => ({
  db: () => ({
    rpc: async (name: string) => ({
      data: name === "my_odp_link" ? world.link : null,
      error: null,
    }),
    functions: {
      invoke: async (_name: string, { body }: { body: unknown }) => {
        world.toServer.push(body);
        return world.server instanceof Response
          ? { data: null, error: { context: world.server.clone() } }
          : { data: world.server, error: world.server ? null : { context: new Error("offline") } };
      },
    },
  }),
}));

import { OAuthResponseError } from "@atproto/oauth-client-browser";
import { LEAVING_KEY } from "./account-return";
import { accountScope } from "./client-metadata";
import { ConnectError, finishReturn, goToHome, placesToTry } from "./connect-account";

const policy = (allowedApps: string[]) => ({
  $type: "com.atproto.memberspace.policy",
  publicRead: true,
  publicWrite: false,
  allowedApps,
});
const allowed = new URLSearchParams({ state: "s", code: "c" });
const sentence = async (run: Promise<unknown>) => {
  const error = await run.then(
    () => null,
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(ConnectError);
  return (error as ConnectError).message;
};

beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = "";
  Object.assign(world, {
    asked: [],
    found: ["https://home.example", DID],
    refusal: null,
    returned: null,
    state: LOGIN,
    home: { getDelegationToken: { token: "proof" }, getSpace: { policy: policy([OTHER]) } },
    toHome: [],
    server: { ok: true, did: DID, clientId: US },
    toServer: [],
    signedOut: 0,
    link: null,
  });
});

describe("the way to the account's home", () => {
  it("asks for the member's own Spaces only, for this login", async () => {
    await goToHome({ known: "https://home.example" }, LOGIN);
    expect(world.asked).toEqual([
      { place: "https://home.example", options: { state: LOGIN, scope: accountScope() } },
    ]);
    expect(window.location.hash).toBe("#at-the-home");
    expect(window.localStorage.getItem(LEAVING_KEY)).toContain(LOGIN);
    expect(world.toServer).toEqual([]);
  });

  it("asks for the shared Space as well when an old profile is still in it", async () => {
    world.link = { did: DID, space_uri: null };
    await goToHome({ known: DID }, LOGIN);
    expect(world.asked[0]?.options.scope).toBe("the whole list");
    world.link = { did: DID, space_uri: "at:space/their-own" };
    await goToHome({ known: DID }, LOGIN);
    expect(world.asked[1]?.options.scope).toBe(accountScope());
  });

  it("takes typed words as a handle first, then as the home's address, and never asks the server", async () => {
    await goToHome({ typed: "  Home.Example " }, LOGIN);
    expect(world.asked.map(({ place }) => place)).toEqual(["home.example", "https://home.example"]);
    expect(world.toServer).toEqual([]);
  });

  it.each([
    ["@anna.example.com", ["anna.example.com", "https://anna.example.com"]],
    ["https://pds.example.com/xrpc?x=1", ["https://pds.example.com"]],
    [DID, [DID]],
    ["http://pds.example.com", []],
    ["https://127.0.0.1", []],
    ["https://localhost", []],
    ["https://me:secret@pds.example.com", []],
    ["https://pds.example.com:8443", []],
    ["192.168.0.1", []],
    ["not an address", []],
    ["", []],
  ])("reads %j as %j", (typed, places) => expect(placesToTry(typed)).toEqual(places));

  it("says in one sentence that the address, or the home, cannot be used", async () => {
    expect(await sentence(goToHome({ typed: "nowhere.example" }, LOGIN))).toBe(
      "No dating account home answers at that address. Check the spelling, or try again in a few minutes.",
    );
    world.found = [];
    expect(await sentence(goToHome({ known: "https://home.example" }, LOGIN))).toBe(
      "The home of your account does not answer right now. Try again in a few minutes.",
    );
    world.refusal = new (OAuthResponseError as unknown as new () => Error)();
    expect(await sentence(goToHome({ typed: "home.example" }, LOGIN))).toBe(
      "That home cannot keep a dating profile. Choose another home.",
    );
    expect(window.localStorage.getItem(LEAVING_KEY)).toBeNull();
  });
});

describe("the way back", () => {
  it("proves the account to the server, then adds this app to the sharing list and keeps the others", async () => {
    expect(await finishReturn(allowed, LOGIN)).toBe(DID);
    expect(world.toServer).toEqual([{ operation: "connectAccount", delegationToken: "proof" }]);
    expect(world.toHome.map(({ call }) => call)).toEqual([
      "getDelegationToken",
      "getSpace",
      "updateSpace",
    ]);
    expect(world.toHome.at(-1)?.body).toMatchObject({ policy: policy([OTHER, US]) });
    expect(world.signedOut).toBe(0);
  });

  it("makes the profile's Space for an account that has none, after the account is connected", async () => {
    world.home["getSpace"] = Response.json({ error: "SpaceNotFound" }, { status: 400 });
    await finishReturn(allowed, LOGIN);
    expect(world.toHome.at(-1)).toMatchObject({
      call: "createSpace",
      body: { policy: policy([US]) },
    });
  });

  it.each([
    [
      "the person said no",
      () => {
        world.returned = new Error("denied");
        return new URLSearchParams({ state: "s", error: "access_denied" });
      },
      "You did not allow Cherishly at your account's home, so nothing was changed.",
    ],
    [
      "the home did not finish",
      () => {
        world.returned = new Error("expired");
        return allowed;
      },
      "Your account's home did not finish the sign-in, so nothing was changed. Try again.",
    ],
    [
      "someone else is signed in to the app by now",
      () => {
        world.state = "login-two";
        return allowed;
      },
      "You are signed in to Cherishly as someone else now, so nothing was changed. Try again.",
    ],
    [
      "the home is away",
      () => {
        world.home["getDelegationToken"] = new TypeError("Failed to fetch");
        return allowed;
      },
      "The home of your account does not answer right now. Try again in a few minutes.",
    ],
    [
      "the home knows no dating profiles",
      () => {
        world.home["getDelegationToken"] = Response.json(
          { error: "MethodNotImplemented" },
          { status: 501 },
        );
        return allowed;
      },
      "That home cannot keep a dating profile. Choose another home.",
    ],
    [
      "the profile is only for people they picked",
      () => {
        world.home["getSpace"] = { policy: { ...policy([OTHER]), publicRead: false } };
        return allowed;
      },
      "Your profile is private in the app you made it with, so Cherishly cannot show it. Change that there, then try again.",
    ],
    [
      "the account belongs to another member",
      () => {
        world.server = Response.json(
          {
            code: "other_person",
            error:
              "Another person on Cherishly already uses this dating account. Choose a different account.",
          },
          { status: 409 },
        );
        return allowed;
      },
      "Another person on Cherishly already uses this dating account. Choose a different account.",
    ],
    [
      "it is another account than the one linked",
      () => {
        world.server = Response.json(
          {
            code: "other_account",
            error:
              "Your profile here is connected to a different dating account. Sign in with that one instead.",
          },
          { status: 409 },
        );
        return allowed;
      },
      "Your profile here is connected to a different dating account. Sign in with that one instead.",
    ],
    [
      "the server names another account than the one that signed in",
      () => {
        world.server = { ok: true, did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", clientId: US };
        return allowed;
      },
      "Cherishly could not connect your account just now, so nothing was changed. Try again.",
    ],
    [
      "the server does not answer",
      () => {
        world.server = null;
        return allowed;
      },
      "Cherishly could not connect your account just now, so nothing was changed. Try again.",
    ],
  ])(
    "ends in one sentence, with nothing changed at the home, when %s",
    async (_name, arrange, words) => {
      const answer = arrange();
      expect(await sentence(finishReturn(answer, LOGIN))).toBe(words);
      expect(world.toHome.filter(({ body }) => body)).toEqual([]);
    },
  );

  it("hands the permission back whenever the account was not connected", async () => {
    world.server = Response.json({ code: "other_person", error: "No." }, { status: 409 });
    await sentence(finishReturn(allowed, LOGIN));
    expect(world.signedOut).toBe(1);
  });

  it("keeps it when only the sharing list could not be changed, and says so", async () => {
    world.home["updateSpace"] = Response.json({}, { status: 503 });
    const error = await finishReturn(allowed, LOGIN).catch((cause: unknown) => cause);
    expect(error).toMatchObject({
      connected: true,
      message:
        "Your account is connected, but its home did not let Cherishly show your profile yet. Try again.",
    });
    expect(world.signedOut).toBe(0);
  });
});
