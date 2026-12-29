// The router resets scroll to the top on a new page only when the address has no hash. A result's
// address carries its code after the "#" (/together/c/<card>#<code>), no element has that id, and
// the router leaves the old position alone: the result then opened at the bottom of the page. So a
// move to another page whose hash names no element opens at the top here. A change of the hash or
// search on the same page (an answer rewrites the result's own address) never scrolls.
type Place = { pathname: string; hash: string };
type Rendered = { fromLocation?: Place | undefined; toLocation: Place };

export function openAtTopWhenHashNamesNothing(router: {
  subscribe: (event: "onRendered", fn: (e: Rendered) => void) => unknown;
}) {
  if (typeof window === "undefined") return;
  router.subscribe("onRendered", ({ fromLocation, toLocation }) => {
    if (!fromLocation || fromLocation.pathname === toLocation.pathname) return;
    if (!toLocation.hash || document.getElementById(toLocation.hash)) return;
    window.scrollTo(0, 0);
  });
}
