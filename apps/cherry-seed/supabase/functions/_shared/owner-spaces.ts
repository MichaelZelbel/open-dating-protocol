import { isValidDid, isValidRecordKey } from "@atproto/syntax";
import { P256Keypair } from "@atproto/crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { BRAND, type Brand } from "./brand-defaults.ts";
import { homeFetch } from "./home-fetch.ts";
import { appId, appJwkSecret } from "./settings.ts";

/**
 * Everything that differs from one home to the next. A member's profile lives on one home; the
 * code that talks to it runs inside `withHome(...)` and reads the addresses from `currentHome()`.
 * Outside any scope the public Open Dating home is meant, so older callers keep working.
 */
export type HomeEndpoints = {
  id: string;
  pdsUrl: string;
  /** The home's account and admission service. */
  accounts: string;
  /** The home's own admission Space (for the public home, the brand's shared Space). */
  sharedSpace: string;
  appId: string;
  /** The app's registered client identity at this home. */
  clientId: string;
  /** The app's private app key at this home. Unset means the `ODP_APP_JWK` secret. */
  appJwk?: JsonWebKey & { kid?: string };
};

/** The id this app is registered under at every home (`ODP_APP_ID`). */
export const ownAppId = (): string => appId();
export const clientIdAt = (accounts: string, id = ownAppId()): string => `${accounts}/v1/apps/${id}/client-metadata.json`;
/** The public Open Dating home, or null when the brand defaults do not name one. */
export function publicEndpoints(brand: Brand = BRAND): HomeEndpoints | null {
  const home = brand.publicHome;
  if (!home) return null;
  return { id: "open-dating", pdsUrl: home.pdsUrl, accounts: home.accounts, sharedSpace: home.sharedSpace,
    appId: ownAppId(), clientId: clientIdAt(home.accounts) };
}

const homeScope = new AsyncLocalStorage<HomeEndpoints>();
export const currentHome = (): HomeEndpoints => {
  const home = homeScope.getStore() ?? publicEndpoints();
  if (!home) throw new Error("ODP_HOMES is not set");
  return home;
};
export const withHome = <T>(home: HomeEndpoints, run: () => T): T => homeScope.run(home, run);

/** The key and client identity Cherishly proves itself with at the current home. */
export function appIdentity(): ProfileReadIdentity {
  const home = currentHome();
  const jwk = home.appJwk ?? (() => {
    const secret = appJwkSecret();
    if (!secret) throw new Error("ODP_APP_JWK is not set");
    return JSON.parse(secret) as JsonWebKey & { kid?: string };
  })();
  return { clientId: home.clientId, jwk };
}
export const SPACE_TYPE = "com.opendatingprotocol.datingSpace";
export const PROFILE_COLLECTION = "com.opendatingprotocol.profile";
export const LISTING_COLLECTION = "com.opendatingprotocol.listing";
export const PROFILE_SPACE_KEY = "profile";
const MEMBERSPACE = "com.atproto.memberspace.policy";
const MAX_APPS = 100;

export type Value = Record<string, unknown>;
export type App = { id: string; name: string; clientId: string };
export type Sharing = { mode: "cherishly-only" | "selected" | "all"; appIds: string[] };
export type NativePolicy = { $type: string; publicRead: true; publicWrite: false; allowedApps: string[] };
export type SpaceGrant = { space: string; credential: string; keypair: P256Keypair };

export class SpaceRequestError extends Error {
  constructor(public status: number, public code: string, operation: string) {
    super(`Open Dating ${operation} returned ${status} (${code})`);
  }
}

export function normalizeConfiguredSpaceUri(uri: string): string {
  return uri.replace(/^at:\/\/([^/]+)\/space\//, "at:space/$1/");
}

export function isDatingSpaceUri(uri: string): boolean {
  const [scheme, authority, type, skey, ...rest] = uri.split("/");
  return scheme === "at:space" && type === SPACE_TYPE && !rest.length &&
    !/\s/.test(uri) && isValidDid(authority) && isValidRecordKey(skey);
}

export function matchesListingTarget(pointer: unknown, expected: string): boolean {
  return typeof pointer === "string" && normalizeConfiguredSpaceUri(pointer) === expected;
}

export function ownerSpaceUri(did: string): string {
  if (!/^did:plc:[a-z2-7]{24}$/.test(did) &&
      !/^did:web:[a-zA-Z0-9.-]+(?::[a-zA-Z0-9._-]+)*$/.test(did))
    throw new Error("Unrecognized profile owner identity");
  return `at:space/${did}/${SPACE_TYPE}/${PROFILE_SPACE_KEY}`;
}

export function canonicalPolicy(clientIds = [currentHome().clientId]): NativePolicy {
  const allowedApps = [...new Set(clientIds)].sort();
  if (!allowedApps.length || allowedApps.length > MAX_APPS) throw new Error("Invalid app allowlist");
  return { $type: MEMBERSPACE, publicRead: true, publicWrite: false, allowedApps };
}

export function verifyPolicy(policy: unknown): NativePolicy {
  const fields = policy as { $type?: unknown; publicRead?: unknown; publicWrite?: unknown; allowedApps?: unknown } | null;
  if (fields?.$type !== MEMBERSPACE || fields.publicRead !== true || fields.publicWrite === true ||
      !Array.isArray(fields.allowedApps) || !fields.allowedApps.length ||
      fields.allowedApps.some((clientId) => !validClientId(clientId))) {
    throw new Error("The profile Space is missing its app permissions");
  }
  return canonicalPolicy(fields.allowedApps);
}

function validClientId(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 255) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password &&
      !url.hash && !url.search && url.pathname !== "/";
  } catch { return false; }
}

export async function connectedApps(): Promise<App[]> {
  const home = currentHome();
  const response = await fetch(`${home.accounts}/v1/apps`, {
    redirect: "error", signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("Could not read connected dating apps");
  const body = await response.json() as { apps?: unknown };
  if (!Array.isArray(body.apps) || body.apps.length > MAX_APPS) throw new Error("Invalid connected app list");
  const apps = body.apps as App[];
  if (apps.some((app) => !app || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(app.id) ||
      typeof app.name !== "string" || !app.name || app.name.length > 100 || !validClientId(app.clientId)) ||
      new Set(apps.map((app) => app.id)).size !== apps.length ||
      new Set(apps.map((app) => app.clientId)).size !== apps.length ||
      !apps.some((app) => app.id === home.appId && app.clientId === home.clientId)) {
    throw new Error("Invalid connected app list");
  }
  return apps;
}

export function selectApps(mode: unknown, appIds: unknown, apps: App[]): { sharing: Sharing; policy: NativePolicy } | null {
  if (mode !== "cherishly-only" && mode !== "selected" && mode !== "all") return null;
  if (!Array.isArray(appIds) || appIds.length > MAX_APPS ||
      appIds.some((id) => typeof id !== "string" || !apps.some((app) => app.id === id))) return null;
  const selected = mode === "all" ? apps.map(({ id }) => id)
    : mode === "selected" ? [...new Set([ownAppId(), ...appIds])] : [ownAppId()];
  if (mode === "selected" && selected.length < 2)
    return { sharing: { mode: "cherishly-only", appIds: [ownAppId()] }, policy: canonicalPolicy() };
  return { sharing: { mode, appIds: selected.sort() },
    policy: canonicalPolicy(apps.filter((app) => selected.includes(app.id)).map((app) => app.clientId)) };
}

export async function pdsJson(path: string, token: string, params: Record<string,string>, body?: unknown): Promise<Value> {
  const query = new URLSearchParams(params);
  const url = `${currentHome().pdsUrl}/xrpc/${path}${query.size ? `?${query}` : ""}`;
  const response = await homeFetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }),
      authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "error", signal: AbortSignal.timeout(10000),
  });
  const data = await response.json().catch(() => ({})) as Value;
  if (!response.ok) throw new SpaceRequestError(response.status, typeof data.error === "string" ? data.error : "", path);
  return data;
}

async function readSpacePolicy(did: string, token: string): Promise<unknown> {
  const result = await pdsJson("com.atproto.space.getSpace", token, { space: ownerSpaceUri(did) });
  if (result.space !== undefined && result.space !== ownerSpaceUri(did)) throw new Error("Wrong profile Space");
  return result.policy;
}

export async function getSpacePolicy(did: string, token: string): Promise<NativePolicy> {
  return verifyPolicy(await readSpacePolicy(did, token));
}

function missingSpace(error: unknown): boolean {
  return error instanceof SpaceRequestError && (error.code === "SpaceNotFound" || error.code === "RecordNotFound");
}

export async function ensureOwnerSpace(did: string, token: string, forceCherishlyOnly = false): Promise<NativePolicy> {
  let rawPolicy: unknown;
  const initialPolicy = canonicalPolicy();
  try { rawPolicy = await readSpacePolicy(did, token); }
  catch (error) {
    if (!missingSpace(error)) throw error;
    const result = await pdsJson("com.atproto.space.createSpace", token, {}, {
      spaceType: SPACE_TYPE, skey: PROFILE_SPACE_KEY, policy: initialPolicy,
    }).catch((creationError: unknown) => {
      // Another request can have created the same stable address since our read.
      if (creationError instanceof SpaceRequestError && creationError.code === "SpaceAlreadyExists") return null;
      throw creationError;
    });
    if (result && result.space !== ownerSpaceUri(did)) throw new Error("Wrong profile Space was created");
    rawPolicy = await readSpacePolicy(did, token);
  }
  if (!forceCherishlyOnly) return verifyPolicy(rawPolicy);
  const policy = rawPolicy as Partial<NativePolicy> | null | undefined;
  if (policy?.$type !== MEMBERSPACE || policy.publicRead !== true || policy.publicWrite !== false ||
      !Array.isArray(policy.allowedApps) || policy.allowedApps.length !== 1 || policy.allowedApps[0] !== currentHome().clientId)
    await setSpacePolicy(did, token, initialPolicy);
  return initialPolicy;
}

export async function setSpacePolicy(did: string, token: string, policy: NativePolicy): Promise<void> {
  const intended = verifyPolicy(policy);
  await pdsJson("com.atproto.space.updateSpace", token, {}, { space: ownerSpaceUri(did), policy: intended });
  const observed = await getSpacePolicy(did, token);
  if (JSON.stringify(observed) !== JSON.stringify(intended)) throw new Error("Profile sharing policy could not be confirmed");
}

function base64url(input: Uint8Array): string {
  return btoa(String.fromCharCode(...input)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export type ProfileReadIdentity = { clientId: string; jwk: JsonWebKey & { kid?: string } };

export async function signAttestation(did: string, jwk: JsonWebKey & { kid?: string }, now = Date.now(),
  clientId = currentHome().clientId): Promise<string> {
  ownerSpaceUri(did);
  if (!validClientId(clientId)) throw new Error("Invalid profile app identity");
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.d || !jwk.kid) throw new Error("Invalid private app key");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const encode = (value: Value) => base64url(new TextEncoder().encode(JSON.stringify(value)));
  const iat = Math.floor(now / 1000);
  const header = encode({ typ: "atproto-client-attestation+jwt", alg: "ES256", kid: jwk.kid });
  const body = encode({ iss: clientId, sub: clientId, aud: `${did}#atproto_pds`,
    iat, exp: iat + 45, jti: crypto.randomUUID() });
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(`${header}.${body}`));
  return `${header}.${body}.${base64url(new Uint8Array(signature))}`;
}

export async function ownerSpaceGrant(
  did: string,
  host = currentHome().pdsUrl,
  identity?: ProfileReadIdentity,
  request: (url: string, init: RequestInit & { body: string }) => Promise<Response> = homeFetch,
): Promise<SpaceGrant> {
  const proof = identity ?? appIdentity();
  const keypair = await P256Keypair.create();
  const space = ownerSpaceUri(did);
  const response = await request(`${host}/xrpc/com.atproto.space.authorizeSpaceSync`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ space, credentialKey: keypair.did(),
      clientAttestation: await signAttestation(did, proof.jwk, Date.now(), proof.clientId) }),
    redirect: "error", signal: AbortSignal.timeout(8000),
  });
  const body = await response.json().catch(() => ({})) as { credential?: unknown; error?: unknown };
  if (!response.ok)
    throw new SpaceRequestError(response.status, typeof body.error === "string" ? body.error : "", "owner profile read");
  if (typeof body.credential !== "string" || !body.credential) throw new Error("Profile read credential is unavailable");
  return { space, credential: body.credential, keypair };
}
