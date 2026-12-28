import { BRAND, type Brand } from "./brand-defaults.ts";
import { clientIdAt, isDatingSpaceUri, normalizeConfiguredSpaceUri, ownAppId, publicEndpoints, type HomeEndpoints } from "./owner-spaces.ts";

/** One place a member's profile can be kept. Members never see these fields; they see `name`. */
export type Home = {
  id: string; name: string; pdsUrl: string; handleDomain: string; backup: boolean;
  /** Where the server talks to this home. */
  endpoints: HomeEndpoints;
  /** the app's token at this home's standby service, when the home can keep backup copies. */
  standbyToken?: string;
  /** Lets this server past the home's limits on sign-in (home-fetch.ts). A secret, like the token above. */
  rateLimitKey?: string;
};
export type HomeConfig = {
  primary: Home;
  /** The backup every new account gets. Null when no backup is configured. */
  defaultBackup: Home | null;
  /** Homes a member may pick as their backup. */
  backups: Home[];
  homes: Home[];
};

/** The home every account lived on before homes became configurable; null when the brand defaults name none. */
export function publicHome(brand: Brand = BRAND): Home | null {
  const endpoints = publicEndpoints(brand);
  if (!endpoints || !brand.publicHome) return null;
  return { id: endpoints.id, name: "An independent public home", pdsUrl: endpoints.pdsUrl,
    handleDomain: brand.publicHome.handleDomain, backup: true, endpoints };
}

const PUBLIC_HOME_ID = "open-dating";

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

function origin(label: string, value: unknown): string {
  if (typeof value !== "string") throw new Error(`${label} needs its address`);
  const url = new URL(value);
  if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash || url.username || url.password)
    throw new Error(`${label} must be a plain https address`);
  return url.origin;
}

function parseHome(value: unknown, brand: Brand): Home {
  const item = (value ?? {}) as Record<string, unknown>;
  if (typeof item.id !== "string" || !ID.test(item.id)) throw new Error("A home needs a plain lowercase id");
  if (typeof item.name !== "string" || !item.name.trim() || item.name.length > 80)
    throw new Error(`Home ${item.id} needs a short name`);
  const pdsUrl = origin(`Home ${item.id}`, item.pdsUrl);
  if (typeof item.handleDomain !== "string" || !HOST.test(item.handleDomain))
    throw new Error(`Home ${item.id} needs a host name for new accounts`);
  const isPublic = item.id === PUBLIC_HOME_ID;
  const fallback = isPublic ? publicEndpoints(brand) : null;
  // A home other than the public one has its own account service, admission Space and app key.
  const accounts = item.accountsUrl === undefined && fallback ? fallback.accounts
    : origin(`Home ${item.id} account service`, item.accountsUrl);
  const configuredSpace = item.spaceUri === undefined && fallback ? fallback.sharedSpace : item.spaceUri;
  const sharedSpace = typeof configuredSpace === "string" ? normalizeConfiguredSpaceUri(configuredSpace) : "";
  if (!isDatingSpaceUri(sharedSpace)) throw new Error(`Home ${item.id} needs its admission Space`);
  // The app is registered under one id everywhere: sharing and intimate settings name that id.
  const appId = ownAppId();
  if (item.appId !== undefined && item.appId !== appId) throw new Error(`Home ${item.id}: the app id must be "${appId}"`);
  const jwk = item.appJwk as (JsonWebKey & { kid?: string }) | undefined;
  if (jwk !== undefined && (jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.d !== "string" || typeof jwk.kid !== "string"))
    throw new Error(`Home ${item.id} has an invalid app key`);
  if (!isPublic && !jwk) throw new Error(`Home ${item.id} needs the app's app key for that home`);
  const standbyToken = item.standbyToken;
  if (standbyToken !== undefined && (typeof standbyToken !== "string" || standbyToken.length < 16))
    throw new Error(`Home ${item.id} has an invalid standby token`);
  const rateLimitKey = item.rateLimitKey;
  if (rateLimitKey !== undefined && (typeof rateLimitKey !== "string" || !/^[\x21-\x7e]{32,}$/.test(rateLimitKey)))
    throw new Error(`Home ${item.id} needs a rateLimitKey of at least 32 characters, without spaces`);
  return {
    id: item.id, name: item.name.trim(), pdsUrl, handleDomain: item.handleDomain, backup: item.backup === true,
    ...(standbyToken ? { standbyToken } : {}),
    ...(rateLimitKey ? { rateLimitKey } : {}),
    endpoints: { id: item.id, pdsUrl, accounts, sharedSpace, appId,
      clientId: clientIdAt(accounts, appId), ...(jwk ? { appJwk: jwk } : {}) },
  };
}

/**
 * `ODP_HOMES` (a server secret) is JSON: `{ "primary": "<id>", "defaultBackup": "<id>" | null,
 * "homes": [{ "id", "name", "pdsUrl", "handleDomain", "backup": true|false,
 * "accountsUrl", "spaceUri", "appJwk", "standbyToken", "rateLimitKey" }] }`. `standbyToken` is the app's
 * token at the home's standby service (`register-app.mjs`), needed for a home offered as a backup.
 * `rateLimitKey` (optional, at least 32 characters) is the key the home's operator gives this server when
 * the home limits sign-ins; it goes with every request to that home's `pdsUrl` and nowhere else. The public home needs only its first five
 * fields (or none, when it is not listed at all); any other home must also name its account
 * service, its admission Space and the app's private key registered there.
 * Unset means today's setup: the public home is the only home and the primary, with no backup.
 * The public home is always known, so accounts created before homes were configurable keep working.
 */
export function homeConfig(raw: string | undefined = Deno.env.get("ODP_HOMES"), brand: Brand = BRAND): HomeConfig {
  const parsed = raw?.trim() ? JSON.parse(raw) as Record<string, unknown> : null;
  const listed = parsed ? (Array.isArray(parsed.homes) ? parsed.homes.map((home) => parseHome(home, brand)) : []) : [];
  if (new Set(listed.map((home) => home.id)).size !== listed.length) throw new Error("Two homes share an id");
  if (new Set(listed.map((home) => home.endpoints.accounts)).size !== listed.length)
    throw new Error("Two homes share an account service");
  const brandHome = publicHome(brand);
  const homes = listed.some((home) => home.id === PUBLIC_HOME_ID) || !brandHome ? listed : [...listed, brandHome];
  if (!homes.length) throw new Error("ODP_HOMES is not set");
  const find = (id: unknown): Home => {
    const home = homes.find((candidate) => candidate.id === id);
    if (!home) throw new Error(`Unknown home ${String(id)}`);
    return home;
  };
  const primary = find(parsed ? parsed.primary ?? brandHome?.id ?? homes[0].id : brandHome?.id ?? homes[0].id);
  const wanted = parsed && "defaultBackup" in parsed ? parsed.defaultBackup : brandHome?.id ?? null;
  const named = wanted === null ? null : find(wanted);
  if (named && !named.backup) throw new Error(`Home ${named.id} is not offered as a backup`);
  // A copy on the home that holds the profile protects nothing, so it is never assigned.
  const defaultBackup = named && named.id !== primary.id ? named : null;
  return { primary, defaultBackup, backups: homes.filter((home) => home.backup), homes };
}

export function homeById(config: HomeConfig, id: string | null | undefined): Home {
  const home = config.homes.find((candidate) => candidate.id === (id ?? PUBLIC_HOME_ID));
  if (!home) throw new Error("This profile is on a home that is no longer configured");
  return home;
}

