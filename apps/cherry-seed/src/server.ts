import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { missingSettingsResponse } from "./config/missing";
import { asTypedOnSite, forwardResponse, namedByProxy, notShared } from "./lib/forward";
import { setHostEnv } from "./config/settings";
import { setRequestContext } from "./lib/request-context";
import { renderErrorPage } from "./lib/error-page";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

const CREDENTIAL_PAGE =
  /^\/(?:auth\/confirm(?:\/[^/]+)?|reset-password|signin|open-dating|telegram|bluesky|(?:invite|join|together\/confirm|waitlist\/(?:confirm|leave))\/[^/]+)\/?$/i;

/** Keeps one-time links out of browser caches and same-origin Referer headers. */
function protectCredentials(request: Request, response: Response): Response {
  const url = new URL(request.url);
  let path = url.pathname;
  try {
    path = decodeURI(path);
  } catch {
    // The router already handles invalid URL encodings.
  }
  // The router can collapse repeated slashes and matches routes without regard to case.
  path = path.replace(/\/{2,}/g, "/");
  const page = request.method === "GET" || request.method === "HEAD";
  const assistantKey = /^\/mcp\/?$/i.test(path) && url.searchParams.has("key");
  if (!(page && CREDENTIAL_PAGE.test(path)) && !assistantKey) return response;
  const protectedResponse = new Response(response.body, response);
  protectedResponse.headers.set("cache-control", "private, no-store");
  protectedResponse.headers.set("referrer-policy", "no-referrer");
  return protectedResponse;
}

/**
 * No other website may show Cherishly inside its own page. Otherwise a stranger's page could lay it,
 * invisible, under something harmless, and a signed-in member's click there would land on "Delete
 * everything" or "Block". Lovable's editor is the one exception: it shows the preview in a frame.
 */
const WHO_MAY_FRAME = "frame-ancestors 'self' https://lovable.dev https://*.lovable.dev";

function keepOutOfFrames(response: Response): Response {
  const out = new Response(response.body, response);
  out.headers.append("content-security-policy", WHO_MAY_FRAME);
  return out;
}

// Hosting compresses every response at the edge. Never compress a body (gzip, brotli,
// CompressionStream) or set content-encoding here or in a server route: the body gets encoded
// twice and renders garbled.
export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    return keepOutOfFrames(await answer(request, env, ctx));
  },
};

async function answer(request: Request, env: unknown, ctx: unknown): Promise<Response> {
  try {
    setHostEnv(env);
    setRequestContext(ctx);
    const forwarded = forwardResponse(request);
    if (forwarded) return protectCredentials(request, forwarded);
    const unavailable = missingSettingsResponse(request);
    if (unavailable) return protectCredentials(request, unavailable);
    const handler = await getServerEntry();
    // togethertest.org reaches this server through its proxy, under cherishly.love's name: the
    // page is drawn at the address typed there, as the browser will draw it (src/lib/forward.ts).
    const typed = asTypedOnSite(request);
    const response = await normalizeCatastrophicSsrResponse(
      await handler.fetch(typed ?? request, env, ctx),
    );
    // what the proxy's header chose is never kept by a cache for cherishly.love's own address
    return protectCredentials(request, namedByProxy(request) ? notShared(response) : response);
  } catch (error) {
    console.error(error);
    return protectCredentials(
      request,
      new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );
  }
}
