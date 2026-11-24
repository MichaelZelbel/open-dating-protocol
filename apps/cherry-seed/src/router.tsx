import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { BAD_ADDRESS_PATH, hasBrokenEncoding } from "./lib/address";
import { routeTree } from "./routeTree.gen";

export const getRouter = () => {
  // One client per request: a module-level QueryClient leaks cached data between SSR requests.
  const queryClient = new QueryClient();

  const router = createRouter({
    routeTree,
    context: { queryClient },
    // Off on purpose: the router's scroll restoration saves every page's scroll position in
    // sessionStorage, and the site promises to keep nothing a visitor did not choose to keep.
    // New pages still open at the top: the router resets scroll on navigation without it.
    scrollRestoration: false,
    // A path with broken percent-encoding is read as an address nothing matches (the not-found
    // page), here in the browser as on the server: see src/lib/address.ts.
    rewrite: {
      input: ({ url }) => {
        if (!hasBrokenEncoding(url.pathname)) return undefined;
        url.pathname = BAD_ADDRESS_PATH;
        return url;
      },
    },
    // Lets Query own freshness; set caching defaults on the QueryClient, not the router.
    defaultPreloadStaleTime: 0,
  });

  return router;
};
