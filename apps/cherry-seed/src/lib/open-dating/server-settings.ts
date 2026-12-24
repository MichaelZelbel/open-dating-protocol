import { configuredSpaceUri } from "../space-address";
import { BRAND } from "@/lib/brand-defaults";

/** An app id is a plain lowercase word; the server functions apply the same rule. */
export const APP_ID = /^[a-z][a-z0-9-]{1,40}$/;

/** The id the server gives the brand's public home (`PUBLIC_HOME_ID` in `_shared/homes.ts`). */
const PUBLIC_HOME_ID = "open-dating";

function required(name: string, brandValue: string | undefined): string {
  const value = process.env[name]?.trim() || brandValue;
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export function appId(): string {
  const id = required("ODP_APP_ID", BRAND.appId);
  if (!APP_ID.test(id)) throw new Error("ODP_APP_ID must be a lowercase word of 2 to 41 letters, digits or dashes");
  return id;
}

export const appName = (): string => required("ODP_APP_NAME", BRAND.appName);

/**
 * The shared Space of the primary home: the `spaceUri` of the home `ODP_HOMES` names as primary,
 * else the brand's public home. Nothing else from `ODP_HOMES` is read (it holds secrets).
 */
export function primarySpaceUri(): string {
  const raw = process.env["ODP_HOMES"]?.trim();
  if (!raw) return required("ODP_HOMES", BRAND.spaceUri);
  let config: { primary?: unknown; homes?: { id?: unknown; spaceUri?: unknown }[] };
  try { config = JSON.parse(raw); }
  catch { throw new Error("ODP_HOMES is not valid JSON"); }
  const primary = config.primary ?? PUBLIC_HOME_ID;
  const home = Array.isArray(config.homes) ? config.homes.find((candidate) => candidate?.id === primary) : undefined;
  if (typeof home?.spaceUri === "string") return configuredSpaceUri(home.spaceUri);
  // The server leaves the public home's Space to the brand unless the home lists its own.
  if (primary === PUBLIC_HOME_ID && home?.spaceUri === undefined && BRAND.spaceUri) return BRAND.spaceUri;
  throw new Error("ODP_HOMES names no primary home with a spaceUri");
}
