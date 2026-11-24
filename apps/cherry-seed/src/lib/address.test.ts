import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, rootRouteId } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import { routeTree } from "@/routeTree.gen";
import { BAD_ADDRESS_PATH, withSafeAddress } from "./address";
import { getRouter } from "../router";

describe("addresses with broken percent-encoding", () => {
  it.each(["/invite/ab%zz", "/profile/%", "/%E0%A4%A"])(
    "the server request for %s is swapped for the unmatched path",
    (path) => {
      const request = new Request(`https://cherishly.love${path}`, { method: "GET" });
      const safe = withSafeAddress(request);
      expect(new URL(safe.url).pathname).toBe(BAD_ADDRESS_PATH);
      expect(new URL(safe.url).search).toBe("");
    },
  );

  it.each(["/invite/abc", "/invite/a%20b", "/together?x=%zz", "/"])(
    "a well-formed address %s is left alone",
    (path) => {
      const request = new Request(`https://cherishly.love${path}`);
      expect(withSafeAddress(request)).toBe(request);
    },
  );

  it("the unmatched path ends on the root route, which shows the not-found page", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });
    expect(router.matchRoutes(BAD_ADDRESS_PATH).at(-1)?.routeId).toBe(rootRouteId);
  });

  it.each(["/invite/ab%zz", "/profile/%"])("the router reads %s as not found", (path) => {
    const router = getRouter();
    router.update({ ...router.options, history: createMemoryHistory({ initialEntries: [path] }) });
    expect(router.latestLocation.pathname).toBe(BAD_ADDRESS_PATH);
    expect(router.matchRoutes(router.latestLocation).at(-1)?.routeId).toBe(rootRouteId);
  });
});
