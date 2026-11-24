import { appName } from "@/config/settings";
import { BrowserOAuthClient } from "@atproto/oauth-client-browser";
import { DatingSpace, SPACE_TYPE, type SpaceConfig } from "./space";
import { SpaceReader } from "./reader";
import { db } from "@/lib/cherishly/client";
import { BRAND } from "@/lib/brand-defaults";

/** A separate local lab uses private PLC and fictional accounts. */
export const LAB_ENABLED = import.meta.env.DEV && import.meta.env["VITE_ODP_LAB_MODE"] === "true";

export function ownProfileSpaceUri(did: string): string {
  return `at://${did}/space/${SPACE_TYPE}/profile`;
}

export function spaceConfig(): SpaceConfig {
  const pdsUrl = LAB_ENABLED
    ? import.meta.env["VITE_ODP_PDS_URL"] as string | undefined
    : BRAND.pdsUrl;
  const spaceUri = LAB_ENABLED ? import.meta.env["VITE_ODP_SPACE_URI"] as string | undefined : BRAND.spaceUri;
  if (!pdsUrl || !spaceUri) throw new Error("Open Dating Protocol Space is not configured");
  if (LAB_ENABLED && !/^http:\/\/127\.0\.0\.1:\d+$/.test(pdsUrl))
    throw new Error("The lab PDS must be bound to this computer only");
  return { pdsUrl, spaceUri };
}

let clientPromise: Promise<BrowserOAuthClient> | null = null;
/** `pdsUrl` is the address of the member's own home, as Cherishly's server reports it. */
type ManagedSession = { did: string; accessJwt: string; spaceUri: string; pdsUrl: string; until: number };

function homeOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.pathname === "/" && !url.username && !url.search && !url.hash ? url.origin : null;
  } catch { return null; }
}
let managedCache: (ManagedSession & { userId: string }) | null = null;
let managedFlight: { userId: string; promise: Promise<ManagedSession | null> } | null = null;

function jwtExpiry(token: string): number {
  try {
    const part = token.split(".")[1] ?? "";
    const padded = part.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    const value = JSON.parse(atob(padded)) as { exp?: number };
    return typeof value.exp === "number" ? value.exp * 1000 : 0;
  } catch { return 0; }
}

async function managedSession(): Promise<ManagedSession | null> {
  const { data: userData, error: userError } = await db().auth.getUser();
  const userId = userData.user?.id;
  if (userError || !userId) { managedCache = null; return null; }
  if (managedCache?.userId === userId && managedCache.until > Date.now()) return managedCache;
  if (managedFlight?.userId === userId) return managedFlight.promise;
  const promise = (async () => {
    const { data, error } = await db().functions.invoke("odp-managed", { body: { operation: "owner-session" } });
    if (error || !data?.ok || typeof data.did !== "string" || typeof data.accessJwt !== "string" ||
      data.spaceUri !== ownProfileSpaceUri(data.did)) return null;
    // An older server answers without an address: that is the public home.
    const pdsUrl = data.pdsUrl === undefined ? spaceConfig().pdsUrl : homeOrigin(data.pdsUrl);
    if (!pdsUrl) return null;
    const until = Math.min(jwtExpiry(data.accessJwt) - 60_000, Date.now() + 10 * 60_000);
    const result = { did: data.did as string, accessJwt: data.accessJwt as string, spaceUri: data.spaceUri as string,
      pdsUrl, until };
    if (until > Date.now()) managedCache = { ...result, userId };
    return result;
  })();
  managedFlight = { userId, promise };
  try { return await promise; }
  finally { if (managedFlight?.promise === promise) managedFlight = null; }
}

export function oauthClient(): Promise<BrowserOAuthClient> {
  const config = spaceConfig();
  clientPromise ??= LAB_ENABLED ? Promise.resolve(new BrowserOAuthClient({
    clientMetadata: {
      client_id: "http://localhost",
      client_name: "Cherishly Open Dating Protocol lab",
      redirect_uris: [`${window.location.origin}/open-dating`],
      scope: `atproto blob:*/* space:${SPACE_TYPE}?authority=${config.spaceUri.split("/")[2]}&skey=${config.spaceUri.split("/").at(-1)}`,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      application_type: "web",
      dpop_bound_access_tokens: true,
    },
    handleResolver: config.pdsUrl,
  })) : BrowserOAuthClient.load({
    clientId: `${window.location.origin}/odp-client-metadata.json`,
    handleResolver: config.pdsUrl,
  });
  return clientPromise;
}

export async function connect(handle: string): Promise<never> {
  return (await oauthClient()).signInRedirect(handle.trim());
}

export type SpaceConnection = {
  did: string;
  space: DatingSpace;
  ownerSpace: boolean;
  managed: boolean;
  reader: () => Promise<SpaceReader>;
  delegationToken: () => Promise<string>;
};

export class OwnerSpaceRequired extends Error {
  constructor() {
    super(`${appName()} could not open a Space you own. Your old profile is still in place. Try again later.`);
  }
}

export function requireOwnerSpace(connection: SpaceConnection): void {
  if (!LAB_ENABLED && !connection.ownerSpace) throw new OwnerSpaceRequired();
}

export async function restoreSpace(): Promise<SpaceConnection | null> {
  let did: string | undefined;
  let spaceUri: string | undefined;
  let isManaged = false;
  let fetchHandler: ((path: string, init?: RequestInit) => Promise<Response>) | undefined;
  if (!LAB_ENABLED && typeof window !== "undefined") {
    const managed = await managedSession();
    if (managed) {
      did = managed.did;
      spaceUri = managed.spaceUri;
      isManaged = true;
      const token = managed.accessJwt;
      const base = managed.pdsUrl;
      fetchHandler = (path: string, init?: RequestInit) => fetch(`${base}${path}`, {
        ...init, headers: { ...(init?.headers ?? {}), authorization: `Bearer ${token}` },
      });
    }
  }
  if (!did || !fetchHandler) {
    // A previously linked external identity can keep its own browser OAuth session. Never
    // substitute a new identity for an existing household link.
    const { data: linked } = LAB_ENABLED ? { data: null } : await db().rpc("my_odp_link");
    const linkedDid = typeof linked?.did === "string" ? linked.did : null;
    const restored = await (await oauthClient()).init().catch((error: unknown) => {
      if (LAB_ENABLED) throw error;
      return null;
    });
    if (restored && (LAB_ENABLED || restored.session.did === linkedDid)) {
      did = restored.session.did;
      if (linked?.space_uri === ownProfileSpaceUri(did)) spaceUri = linked.space_uri;
      fetchHandler = restored.session.fetchHandler.bind(restored.session);
    }
  }
  if (!did || !fetchHandler) return null;
  const owner = did;
  const request = fetchHandler;
  // The shared Space of the public home (reading other, older profiles) is always that one; a member's
  // own profile is written and read through `request`, which already points at their own home.
  const legacyConfig = spaceConfig();
  const config = spaceUri ? { ...legacyConfig, spaceUri } : legacyConfig;
  return {
    did: owner,
    space: new DatingSpace(config, request),
    ownerSpace: Boolean(spaceUri),
    managed: isManaged,
    delegationToken: async () => {
      const q = new URLSearchParams({ space: legacyConfig.spaceUri });
      const response = await request(`/xrpc/com.atproto.space.getDelegationToken?${q}`);
      if (!response.ok) throw new Error("The AT account could not authorize this Space");
      const data = await response.json() as { token?: string };
      if (!data.token) throw new Error("The AT account returned no Space authorization");
      return data.token;
    },
    reader: async () => {
      if (readerCache && readerCache.did === owner && readerCache.spaceUri === legacyConfig.spaceUri && readerCache.until > Date.now())
        return readerCache.reader;
      const reader = await SpaceReader.authorize(legacyConfig, {
        did: owner,
        fetchHandler: request,
      }, LAB_ENABLED ? (import.meta.env["VITE_ODP_PLC_URL"] as string | undefined) ?? "https://plc.directory" : "https://plc.directory");
      readerCache = { did: owner, spaceUri: legacyConfig.spaceUri, until: Date.now() + 8 * 60_000, reader };
      return reader;
    },
  };
}

let readerCache: { did: string; spaceUri: string; until: number; reader: SpaceReader } | null = null;

export async function disconnect(): Promise<void> {
  const client = await oauthClient();
  const result = await client.initRestore();
  await result?.session.signOut();
  readerCache = null;
  managedCache = null;
}
