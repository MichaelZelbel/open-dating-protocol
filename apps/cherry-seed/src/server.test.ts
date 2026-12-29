// @vitest-environment node
import { expect, it, vi } from "vitest";
import server from "./server";

vi.mock("./lib/forward", () => ({
  forwardResponse: (request: Request) => {
    const url = new URL(request.url);
    return url.hostname === "old.example.test"
      ? Response.redirect(new URL(url.pathname, "https://app.example.test"), 301)
      : null;
  },
  asTypedOnSite: () => null,
  namedByProxy: () => false,
  notShared: (response: Response) => response,
}));
vi.mock("./config/missing", () => ({ missingSettingsResponse: () => null }));
vi.mock("@tanstack/react-start/server-entry", () => ({
  default: {
    fetch: () => new Response("page", { headers: { "cache-control": "public, max-age=60" } }),
  },
}));

const serve = (path: string, method = "GET", origin = "https://app.example.test") =>
  server.fetch(new Request(`${origin}${path}`, { method }), {}, {});

it.each([
  "/auth/confirm?token_hash=fixture",
  "/auth/confirm/L2Jyb3dzZQ?token_hash=fixture",
  "/reset-password?token_hash=fixture",
  "/open-dating?code=fixture&state=state",
  "/bluesky#state=fixture",
  "/bluesky?state=fixture&code=fixture",
  "/signin?next=%2Fjoin%2Ffixture",
  "/join/fixture",
  "/invite/fixture",
  "/waitlist/confirm/fixture",
  "/waitlist/leave/fixture",
  "/together/confirm/fixture",
  "/%61uth/confirm/?token_hash=fixture",
])("keeps credentials on %s out of referrers and caches", async (path) => {
  const response = await serve(path);
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.text()).toBe("page");
});

it.each(["/browse", "/affiliate?via=fixture", "/together", "/waitlist"])(
  "keeps normal response headers on %s",
  async (path) => {
    const response = await serve(path);
    expect(response.headers.get("referrer-policy")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
  },
);

it("keeps the protection on a redirect and a personal assistant response", async () => {
  const redirect = await serve("/join/fixture", "HEAD", "https://old.example.test");
  expect(redirect.status).toBe(301);
  expect(redirect.headers.get("location")).toBe("https://app.example.test/join/fixture");
  expect(redirect.headers.get("referrer-policy")).toBe("no-referrer");
  expect(redirect.headers.get("cache-control")).toBe("private, no-store");

  const personal = await serve("/mcp?key=fixture", "POST");
  expect(personal.headers.get("referrer-policy")).toBe("no-referrer");
  expect(personal.headers.get("cache-control")).toBe("private, no-store");
});

it("lets no other website show a page inside its own, on pages, forwards and one-time links", async () => {
  const own = "frame-ancestors 'self' https://lovable.dev https://*.lovable.dev";
  for (const path of ["/", "/browse", "/account", "/signin", "/join/fixture", "/together"]) {
    expect((await serve(path)).headers.get("content-security-policy")).toBe(own);
  }
  const forward = await serve("/account", "GET", "https://old.example.test");
  expect(forward.status).toBe(301);
  expect(forward.headers.get("content-security-policy")).toBe(own);
});
