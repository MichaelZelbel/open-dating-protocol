import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { siteAddress, sitePage } from "./extensions/registry";
import { hasBrokenEncoding, safeAddressPath } from "./lib/address";
import { openAtTopWhenHashNamesNothing } from "./lib/scroll-top";
import { routeTree } from "./routeTree.gen";

function hostOf(origin: string): string {
  try {
    return new URL(origin).hostname;
  } catch {
    return "";
  }
}

export const getRouter = () => {
  // One client per request: a module-level QueryClient leaks cached data between SSR requests.
  const queryClient = new QueryClient();

  const router = createRouter({
    routeTree,
    // The host the page is drawn for: the address the visitor typed on the server (src/server.ts sets
    // the router's origin from it) and the page's own in the browser, so both read the same.
    context: { queryClient, host: (): string => hostOf(router.origin) },
    // Off on purpose: the router's scroll restoration saves every page's scroll position in
    // sessionStorage, and the site promises to keep nothing a visitor did not choose to keep.
    // New pages open at the top: the router resets scroll on navigation, except to an address with a
    // hash (a result's code), which openAtTopWhenHashNamesNothing below takes care of.
    scrollRestoration: false,
    rewrite: {
      input: ({ url }) => {
        // A second site's own host shows its pages at shorter paths (Extension.site.address):
        // togethertest.org/ai is the page /together/ai. The server reads the address the visitor
        // typed, as the browser does (src/server.ts), so both draw the same page and the same links.
        const page = sitePage(url);
        if (page !== null) url.pathname = page;
        // A path with broken percent-encoding is read as an address nothing matches (the not-found
        // page), here in the browser as on the server: see src/lib/address.ts.
        if (hasBrokenEncoding(url.pathname)) url.pathname = safeAddressPath(url.pathname);
        return url;
      },
      // Every link and every address the router writes on that host: /together/ai shows as /ai.
      output: ({ url }) => {
        const shown = siteAddress(url);
        if (shown === null) return undefined;
        const to = new URL(shown, url);
        to.search = url.search;
        to.hash = url.hash;
        return to;
      },
    },
    // Lets Query own freshness; set caching defaults on the QueryClient, not the router.
    defaultPreloadStaleTime: 0,
  });

  openAtTopWhenHashNamesNothing(router);
  return router;
};
