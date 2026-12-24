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

// Hosting compresses every response at the edge. Never compress a body (gzip, brotli,
// CompressionStream) or set content-encoding here or in a server route: the body gets encoded
// twice and renders garbled.
export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      setHostEnv(env);
      setRequestContext(ctx);
      const forwarded = forwardResponse(request);
      if (forwarded) return forwarded;
      const unavailable = missingSettingsResponse(request);
      if (unavailable) return unavailable;
      const handler = await getServerEntry();
      // togethertest.org reaches this server through its proxy, under cherishly.love's name: the
      // page is drawn at the address typed there, as the browser will draw it (src/lib/forward.ts).
      const typed = asTypedOnSite(request);
      const response = await normalizeCatastrophicSsrResponse(
        await handler.fetch(typed ?? request, env, ctx),
      );
      // what the proxy's header chose is never kept by a cache for cherishly.love's own address
      return namedByProxy(request) ? notShared(response) : response;
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },
};
