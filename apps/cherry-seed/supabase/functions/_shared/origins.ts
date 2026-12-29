import { appOriginOf, PRODUCTION_ORIGIN } from "./app-origin.ts";
import { BRAND, type Brand } from "./brand-defaults.ts";
import { setting } from "./settings.ts";

/** The one production origin; every function imports it so none can drift from the others. */
export { PRODUCTION_ORIGIN };

/** The address this app signs its listings with (app-origin.ts). */
export const ownOrigin = (brand: Brand = BRAND): string =>
  appOriginOf(setting("ODP_APP_ID") ?? brand.appId, setting("ODP_APP_ORIGIN"));

const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

/**
 * The browser origins the app is served from besides the production one: the instance's own address
 * (`ODP_APP_ORIGIN`) and, for a loopback address, its twin, since `up.sh` publishes the app on 127.0.0.1
 * and a browser may be opened at either `localhost` or `127.0.0.1`.
 */
export function ownAppOrigins(configured: string | undefined = setting("ODP_APP_ORIGIN")): string[] {
  if (!configured) return [];
  const match = LOOPBACK.exec(configured);
  if (!match) return [configured];
  const twin = match[1] === "localhost" ? "127.0.0.1" : "localhost";
  return [configured, `http://${twin}${match[2] ?? ""}`];
}

/** The request's origin when it is the production origin or one of the app's own; otherwise null. */
export function acceptedOrigin(requestOrigin: string | null, production: string = PRODUCTION_ORIGIN, own: string[] = ownAppOrigins()): string | null {
  return requestOrigin !== null && (requestOrigin === production || own.includes(requestOrigin)) ? requestOrigin : null;
}
