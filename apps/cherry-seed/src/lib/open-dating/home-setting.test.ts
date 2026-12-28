// @vitest-environment jsdom
// The browser takes the home's address and the shared Space from the app's settings (ODP_HOMES), with
// the brand's built-in values only where there are any. Here the brand has none, as in an export.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  loaded: [] as { clientId: string; handleResolver: string }[],
  authorized: [] as string[],
  clientFails: false,
}));

vi.mock("@/lib/brand-defaults", () => ({ BRAND: {} }));
vi.mock("@atproto/oauth-client-browser", () => ({
  OAuthResponseError: class OAuthResponseError extends Error {},
  BrowserOAuthClient: {
    load: async (options: { clientId: string; handleResolver: string }) => {
      world.loaded.push(options);
      if (world.clientFails) throw new Error("the client document is not served");
      return {
        clientMetadata: { scope: "the whole list" },
        authorize: async (place: string) => {
          world.authorized.push(place);
          return new URL("#at-the-home", window.location.href);
        },
      };
    },
  },
}));
vi.mock("@/lib/cherishly/client", () => ({
  db: () => ({ rpc: async () => ({ data: null, error: null }) }),
}));

import { resolveSettings } from "@/config/settings";
import type * as AuthModule from "./auth";
import type * as ConnectModule from "./connect-account";

// the sign-in client is kept per module, so each test starts from a fresh one
let configuredHome: typeof AuthModule.configuredHome;
let NotConfigured: typeof AuthModule.NotConfigured;
let spaceConfig: typeof AuthModule.spaceConfig;
let ConnectError: typeof ConnectModule.ConnectError;
let goToHome: typeof ConnectModule.goToHome;
let SENTENCES: typeof ConnectModule.SENTENCES;

const SPACE = "at:space/did:plc:d3dxmnets3bsqzyrkuja6alw/com.opendatingprotocol.datingSpace/main";
const HOMES = JSON.stringify({
  primary: "local",
  homes: [
    {
      id: "local",
      name: "Local home",
      pdsUrl: "https://pds.kept.example",
      spaceUri: SPACE,
      appJwk: { kty: "EC", crv: "P-256", d: "private-part", kid: "k" },
      standbyToken: "secret-standby-token",
      rateLimitKey: "secret-rate-limit-key-0123456789-abcdef",
    },
    { id: "other", name: "Other", pdsUrl: "https://pds.other.example", spaceUri: SPACE },
  ],
});
const withSettings = (env: Record<string, string>) => {
  window.__APP_SETTINGS__ = resolveSettings(env, {});
};

beforeEach(async () => {
  vi.resetModules();
  ({ configuredHome, NotConfigured, spaceConfig } = await import("./auth"));
  ({ ConnectError, goToHome, SENTENCES } = await import("./connect-account"));
  Object.assign(world, { loaded: [], authorized: [], clientFails: false });
  delete window.__APP_SETTINGS__;
});
afterEach(() => {
  delete window.__APP_SETTINGS__;
});

describe("the home setting reaches the browser", () => {
  it("takes the primary home's address and Space from ODP_HOMES", () => {
    withSettings({ ODP_HOMES: HOMES });
    expect(spaceConfig()).toEqual({ pdsUrl: "https://pds.kept.example", spaceUri: SPACE });
    expect(configuredHome()).toBe("https://pds.kept.example");
  });

  it("hands the page no secret of ODP_HOMES", () => {
    withSettings({ ODP_HOMES: HOMES, SUPABASE_SERVICE_ROLE_KEY: "service-secret" });
    const page = JSON.stringify(window.__APP_SETTINGS__);
    for (const secret of ["private-part", "secret-standby-token", "secret-rate-limit-key", "service-secret"])
      expect(page).not.toContain(secret);
  });

  it("says plainly that nothing is set, and leaves a broken setting unread", () => {
    withSettings({});
    expect(() => spaceConfig()).toThrow(NotConfigured);
    expect(configuredHome()).toBeNull();
    withSettings({ ODP_HOMES: "{not json" });
    expect(window.__APP_SETTINGS__?.pdsUrl).toBe("");
  });
});

describe("signing in at a home", () => {
  it("starts at the home the member picked, with no setting at all", async () => {
    withSettings({});
    await goToHome({ known: "https://pds.kept.example" }, "login-one");
    expect(world.authorized).toEqual(["https://pds.kept.example"]);
    expect(world.loaded[0]?.handleResolver).toBe("https://pds.kept.example");
  });

  it("looks a typed handle up at the app's own home when that is set", async () => {
    withSettings({ ODP_HOMES: HOMES });
    await goToHome({ typed: "anna.example.com" }, "login-one");
    expect(world.loaded[0]?.handleResolver).toBe("https://pds.kept.example");
    expect(world.authorized).toEqual(["anna.example.com"]);
  });

  it("does not blame the home when the app has nothing to look a handle up with", async () => {
    withSettings({});
    const error = await goToHome({ typed: "anna.example.com" }, "login-one").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectError);
    expect((error as InstanceType<typeof ConnectError>).message).toBe(SENTENCES.notSetUp());
    expect(SENTENCES.notSetUp()).toMatch(/cannot open that home yet\.$/);
    expect(world.authorized).toEqual([]);
  });

  it("does not blame the home when the app itself cannot start the sign-in", async () => {
    withSettings({});
    world.clientFails = true;
    const error = await goToHome({ known: "https://pds.kept.example" }, "login-one").catch((e: unknown) => e);
    expect((error as InstanceType<typeof ConnectError>).message).toBe(SENTENCES.notSetUp());
  });
});
