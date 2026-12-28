// The one way this server asks a home (a PDS) for anything. A new call that goes past it fails
// home-fetch.test.ts.
import { homeConfig } from "./homes.ts";

const KEY_HEADER = "x-ratelimit-bypass";
export const HOME_BUSY = "Too many requests right now. Try again in a few minutes.";

/** The home answers no more requests for now. It says nothing about the account, the password or the record. */
export class HomeBusy extends Error {
  override name = "HomeBusy";
  readonly status = 429;
  readonly code = "too_many_requests";
  constructor() {
    super(HOME_BUSY);
  }
}

/**
 * `fetch` for an address at a home. This server signs in for all members, so a home that limits sign-ins
 * per address gives it a key (`rateLimitKey` in `ODP_HOMES`): it is sent to exactly that home's `pdsUrl`
 * and to no other address, so a redirect is never followed. Too many requests all the same is a HomeBusy.
 */
export async function homeFetch(url: string | URL, init: RequestInit = {}): Promise<Response> {
  const { origin } = new URL(url);
  const headers = new Headers(init.headers);
  headers.delete(KEY_HEADER);
  const key = homeConfig().homes.find((home) => home.pdsUrl === origin)?.rateLimitKey;
  if (key) headers.set(KEY_HEADER, key);
  const response = await fetch(url, {
    ...init,
    headers,
    redirect: "error",
    signal: init.signal ?? AbortSignal.timeout(10_000),
  });
  await refuseWhenBusy(response);
  return response;
}

/** For the few answers that come from a member's own home over another client (odp-bind/security.ts). */
export async function refuseWhenBusy(response: { status: number; body?: unknown }): Promise<void> {
  if (response.status !== 429) return;
  if (response.body instanceof ReadableStream) await response.body.cancel().catch(() => {});
  throw new HomeBusy();
}
