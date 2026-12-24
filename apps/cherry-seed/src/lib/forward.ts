// Addresses that are answered with a forward instead of a page: an old address of the site, or a
// second address that shows only one part of it. The parts decide (src/extensions); this file only
// turns their answer into a response on the server and into a page change in the browser.
import { forwardFor, isSiteHost } from "@/extensions/registry";
import type { Forward } from "@/extensions/types";

/** The forward for this address, or null when it is served here. Never forwards to itself. */
export function forwardOf(url: URL): Forward | null {
  const forward = forwardFor(url);
  if (!forward) return null;
  try {
    const to = new URL(forward.to, url);
    return to.href === url.href ? null : { to: to.href, permanent: forward.permanent };
  } catch {
    return null;
  }
}

const HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/**
 * The address the visitor typed. A second address served through a proxy in front of the host
 * (togethertest.org) reaches this server under the site's own name; the proxy names the address
 * it was asked for in `x-original-host`. Trusting it is safe: it only chooses which forward
 * applies, and every forward leads to one of the site's own addresses.
 */
export function addressAsTyped(request: Request): URL | null {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return null;
  }
  const original = (request.headers.get("x-original-host") ?? "").trim().toLowerCase();
  if (HOST.test(original)) url.hostname = original;
  return url;
}

/** Whether the address was decided by the `x-original-host` header rather than by the request's own. */
function decidedByHeader(request: Request, typed: URL): boolean {
  try {
    return new URL(request.url).hostname.toLowerCase() !== typed.hostname;
  } catch {
    return false;
  }
}

/** Whether the proxy in front named another address than the request's own (`x-original-host`). */
export function namedByProxy(request: Request): boolean {
  const typed = addressAsTyped(request);
  return typed !== null && decidedByHeader(request, typed);
}

/**
 * A page load that reached this server through the proxy of a second site with a host of its own
 * (togethertest.org), as the visitor made it: the same request at the address typed there. The
 * router then reads and writes that site's own addresses (src/router.tsx) exactly as the browser
 * does, so the server's page and links are the ones the browser draws over them. Null for every
 * other request. Only page loads (GET and HEAD) move: a server function call keeps its address,
 * because its cross-site check (src/start.ts) compares the origin the proxy names, cherishly.love,
 * with the request's own.
 */
export function asTypedOnSite(request: Request): Request | null {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const typed = addressAsTyped(request);
  if (!typed || !decidedByHeader(request, typed) || !isSiteHost(typed.hostname)) return null;
  if (typed.pathname.startsWith("/_serverFn/")) return null;
  try {
    return new Request(typed, request);
  } catch {
    return null;
  }
}

/**
 * `response`, marked so that no shared cache stores it. Whoever sends `x-original-host` chooses what
 * the server draws for a cherishly.love address (the Together Test's start for `/` with
 * togethertest.org), and a cache that kept that answer under the plain address would show it to
 * every visitor of cherishly.love. `private` keeps it out of every shared cache and still lets the
 * visitor's own browser keep the page for its back button (`no-store` would not); `Vary` says the
 * same to any cache that reads it. An answer already `no-store` stays so.
 */
export function notShared(response: Response): Response {
  const out = new Response(response.body, response);
  if (!/\bno-store\b/i.test(out.headers.get("cache-control") ?? ""))
    out.headers.set("cache-control", "private");
  if (!/\bx-original-host\b/i.test(out.headers.get("vary") ?? ""))
    out.headers.append("vary", "X-Original-Host");
  return out;
}

/** A forward's target without the `key` query parameter: a personal key never rides in a redirect. */
function withoutKey(href: string): string {
  const to = new URL(href);
  if (!to.searchParams.has("key")) return href;
  to.searchParams.delete("key");
  return to.href;
}

/**
 * The server's answer for a forwarded address. A page visit gets 301 or 302; a request that carries
 * data (a form, an assistant call) gets 308 or 307, so it is sent again unchanged.
 *
 * The header `x-original-host` can be set by any client, so a forward it decides is never stored
 * (`no-store`) and never carries a personal key (`?key=`): a shared cache holding it under the plain
 * URL would send every visitor away. The assistant door (`/mcp`) is never stored either way. On the
 * request's own old address a key stays in the redirect (addresses handed out earlier still work).
 */
export function forwardResponse(request: Request): Response | null {
  const url = addressAsTyped(request);
  if (!url) return null;
  const forward = forwardOf(url);
  if (!forward) return null;
  const byHeader = decidedByHeader(request, url);
  const isMcp = url.pathname === "/mcp" || url.pathname === "/mcp/";
  // www.togethertest.org/mcp leads to togethertest.org/mcp, which has no key to give away.
  const toOwnDoor = new URL(forward.to).hostname === url.hostname.replace(/^www\./, "");
  if (byHeader && isMcp && url.searchParams.has("key") && !toOwnDoor) {
    const to = new URL(withoutKey(forward.to));
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message: `This address has moved. Use ${to.origin}${to.pathname}?key=<your key> (or send the key as "Authorization: Bearer <key>").`,
        },
      }),
      {
        status: 410,
        headers: {
          "cache-control": "no-store",
          "content-type": "application/json",
          "access-control-allow-origin": "*",
        },
      },
    );
  }
  const plain = request.method === "GET" || request.method === "HEAD";
  const status = forward.permanent ? (plain ? 301 : 308) : plain ? 302 : 307;
  return new Response(null, {
    status,
    headers: {
      location: byHeader ? withoutKey(forward.to) : forward.to,
      "cache-control":
        forward.permanent && !byHeader && !isMcp ? "public, max-age=3600" : "no-store",
    },
  });
}

/**
 * In the browser, before a page change to `href`: where it must go instead, or null to stay. `here`
 * says whether that place is on this same address (the router can go there itself).
 */
export function browserForward(href: string): { to: string; here: boolean } | null {
  if (typeof window === "undefined") return null;
  const forward = forwardOf(new URL(href, window.location.href));
  if (!forward) return null;
  const to = new URL(forward.to);
  return to.origin === window.location.origin
    ? { to: `${to.pathname}${to.search}${to.hash}`, here: true }
    : { to: to.href, here: false };
}
