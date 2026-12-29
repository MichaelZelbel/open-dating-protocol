// The address an app signs its listings with (`createdBy` in the Lexicon: "the origin of the client that
// created it"). One account can be used in several apps, and each app finds its own listing by it. The
// functions and the page import this same file, so that both always arrive at the same words. No Deno, no
// package and nothing from the browser in here.

/** Cherishly's address, and what every copy of this code signed with before a copy had its own. */
export const PRODUCTION_ORIGIN = "https://cherishly.love";

/**
 * This app's own address. Cherishly's never changes, whatever its settings name (a preview has an
 * address of its own); any other app's is `ODP_APP_ORIGIN`, the same setting at the site and at the functions.
 */
export function appOriginOf(appId: string | undefined, configured: string | undefined): string {
  if (appId === "cherishly" || !configured) return PRODUCTION_ORIGIN;
  try {
    const url = new URL(configured.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : PRODUCTION_ORIGIN;
  } catch {
    return PRODUCTION_ORIGIN;
  }
}

/**
 * Whether a listing is this app's own. One signed the old way may be Cherishly's: it counts only when it is
 * exactly the listing this app's database links to (`linked`), and gets the right address when it is next saved.
 */
export const isOwnListing = (createdBy: unknown, origin: string, linked: boolean): boolean =>
  createdBy === origin || (linked && createdBy === PRODUCTION_ORIGIN);
