import { appName, settings } from "@/config/settings";
import { BrowserOAuthClient, type OAuthSession } from "@atproto/oauth-client-browser";
import { DatingSpace, type SpaceConfig, type SpaceTransport } from "./space";
import { configuredSpaceUri, SPACE_TYPE } from "../space-address";
import { SpaceReader } from "./reader";
import { takeAccountReturn } from "./account-return";
import { labClientMetadata } from "./client-metadata";
import { accountShut, forgetOwnAccount, myDatingAccount, noteOwnAccountOpen, ownAccountRefusal, rememberedOwnAccount, type DatingAccount } from "./own-account";
import { backendKey, backendUrl, db } from "@/lib/cherishly/client";
import { BRAND } from "@/lib/brand-defaults";

/** A separate local lab uses private PLC and fictional accounts. */
export const LAB_ENABLED = import.meta.env.DEV && import.meta.env["VITE_ODP_LAB_MODE"] === "true";

export function ownProfileSpaceUri(did: string): string {
  return `at:space/${did}/${SPACE_TYPE}/profile`;
}

/**
 * The home and shared Space of this app: the running app's settings (`ODP_HOMES`, read by the server
 * and handed to the page), else the brand's built-in values. Public values only.
 */
export function spaceConfig(): SpaceConfig {
  const configured = settings();
  const pdsUrl = LAB_ENABLED
    ? import.meta.env["VITE_ODP_PDS_URL"] as string | undefined
    : configured.pdsUrl || BRAND.pdsUrl;
  const spaceUri = LAB_ENABLED
    ? import.meta.env["VITE_ODP_SPACE_URI"] as string | undefined
    : configured.spaceUri || BRAND.spaceUri;
  if (!pdsUrl || !spaceUri) throw new NotConfigured();
  if (LAB_ENABLED && !/^http:\/\/127\.0\.0\.1:\d+$/.test(pdsUrl))
    throw new Error("The lab PDS must be bound to this computer only");
  return { pdsUrl, spaceUri: configuredSpaceUri(spaceUri) };
}

/** This app has no home address or shared Space in its settings (see docs/self-host.md). */
export class NotConfigured extends Error {
  constructor() { super("Open Dating Protocol Space is not configured"); }
}

/** The home address that is set for this app, or null when none is. */
export function configuredHome(): string | null {
  try { return spaceConfig().pdsUrl; } catch { return null; }
}

/**
 * An account Cherishly's server keeps, open for a few minutes. The browser never gets its token, only a
 * sealed `handle` with which the server makes a call for it (odp-managed/account-call.ts). `pdsUrl` is
 * the address of the member's own home.
 */
type ManagedSession = { did: string; handle: string; spaceUri: string; pdsUrl: string; until: number };

function homeOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.pathname === "/" && !url.username && !url.search && !url.hash ? url.origin : null;
  } catch { return null; }
}
let managedCache: (ManagedSession & { userId: string }) | null = null;
let managedFlight: { userId: string; promise: Promise<ManagedSession | DatingAccount | null> } | null = null;

async function managedSession(): Promise<ManagedSession | DatingAccount | null> {
  const { data: userData, error: userError } = await db().auth.getUser();
  const userId = userData.user?.id;
  if (userError || !userId) { managedCache = null; return null; }
  if (managedCache?.userId === userId && managedCache.until > Date.now()) return managedCache;
  const ownAccount = rememberedOwnAccount(userId);
  if (ownAccount) return ownAccount;
  if (managedFlight?.userId === userId) return managedFlight.promise;
  const promise = (async () => {
    const asked = Date.now();
    const { data, error } = await db().functions.invoke("odp-managed", { body: { operation: "owner-session", handle: true } });
    const refusal = await ownAccountRefusal(userId, error);
    if (error) return refusal;
    const pdsUrl = homeOrigin(data?.pdsUrl);
    if (!data?.ok || typeof data.did !== "string" || typeof data.handle !== "string" ||
      typeof data.expiresIn !== "number" || data.spaceUri !== ownProfileSpaceUri(data.did) || !pdsUrl) return null;
    // a minute to spare, so that it does not run out on its way
    managedCache = { did: data.did, handle: data.handle, spaceUri: data.spaceUri, pdsUrl,
      until: asked + data.expiresIn * 1000 - 60_000, userId };
    return managedCache;
  })();
  managedFlight = { userId, promise };
  try { return await promise; }
  finally { if (managedFlight?.promise === promise) managedFlight = null; }
}

/**
 * Calls to an account the server keeps: the server makes each one, and answers as the home does. A new
 * handle is asked for when the old one runs out, so saving a big gallery may take longer than one lasts.
 */
function managedRequest(did: string): SpaceTransport {
  return async (path, init) => {
    const open = managedCache?.did === did && managedCache.until > Date.now() ? managedCache : await managedSession();
    const { data } = await db().auth.getSession();
    if (!open || "state" in open || open.did !== did || !data.session)
      throw new Error(accountShut("Your profile is unavailable right now. Try again."));
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${data.session.access_token}`);
    headers.set("apikey", backendKey());
    headers.set("x-account-handle", open.handle);
    headers.set("x-account-call", path.replace(/^\/xrpc\//, ""));
    const response = await fetch(`${backendUrl()}/functions/v1/odp-managed`, { ...init, method: "POST", headers });
    // The account moved or changed hands: the next call asks the server anew.
    if (response.status === 401) managedCache = null;
    return response;
  };
}

/**
 * The sign-in client. `home` is the address of the home the member picked: it also looks up handles,
 * so a picked home needs no setting of its own. Without one, the app's own home setting is used when
 * there is one; a handle typed without any home known cannot be looked up and gives `NotConfigured`.
 * Everything after the first step (the return, restoring, revoking) never looks a handle up.
 */
const clients = new Map<string, Promise<BrowserOAuthClient>>();
export function oauthClient(home?: string): Promise<BrowserOAuthClient> {
  try {
    const resolver = home ?? (LAB_ENABLED ? spaceConfig().pdsUrl : configuredHome() ?? window.location.origin);
    const found = clients.get(resolver);
    if (found) return found;
    const made = LAB_ENABLED ? Promise.resolve(new BrowserOAuthClient({
      clientMetadata: labClientMetadata(window.location.origin, `${appName()} lab`, spaceConfig().spaceUri),
      handleResolver: resolver,
      allowHttp: true,
    })) : BrowserOAuthClient.load({
      clientId: `${window.location.origin}/odp-client-metadata.json`,
      handleResolver: resolver,
    }).catch((error: unknown) => { clients.delete(resolver); throw error; });
    clients.set(resolver, made);
    return made;
  } catch (error) { return Promise.reject(error); }
}

/** Where an account's home sends the person back to. */
export const returnAddress = () => `${window.location.origin}/open-dating` as `https://${string}`;

/** The lab's own member: the answer in the address, else the session of the last visit. */
async function labSession(): Promise<OAuthSession | undefined> {
  const client = await oauthClient();
  const answer = takeAccountReturn();
  const restored = answer
    ? await client.initCallback(answer, returnAddress())
    : await client.initRestore();
  return restored?.session;
}

/** The listing in this account that the app's own database links to, or null. */
async function linkedListing(did: string): Promise<string | null> {
  if (LAB_ENABLED) return null;
  const { data, error } = await db().rpc("my_odp_link");
  if (error) throw error;
  return data?.did === did && typeof data.listing_uri === "string" ? data.listing_uri : null;
}

/** A permission this browser holds for exactly this account, or null. */
async function heldPermission(did: string): Promise<OAuthSession | null> {
  try { return await (await oauthClient()).restore(did); }
  catch { return null; }
}

export type SpaceConnection = {
  did: string;
  space: DatingSpace;
  ownerSpace: boolean;
  managed: boolean;
  /** The member's own account, which only this browser can write to, not one the server keeps for them. */
  own: boolean;
  /** Any other call to the account's own home, signed in as its owner (account-space.ts, chat-copies.ts). */
  request: SpaceTransport;
  /** The address of the account's home, or null when this browser cannot say. */
  home: () => Promise<string | null>;
  reader: () => Promise<SpaceReader>;
  delegationToken: () => Promise<string>;
};

export class OwnerSpaceRequired extends Error {
  constructor() {
    super(`${appName()} could not open your own dating account. Your old profile is still in place. Try again later.`);
  }
}

export function requireOwnerSpace(connection: SpaceConnection): void {
  if (!LAB_ENABLED && !connection.ownerSpace) throw new OwnerSpaceRequired();
}

/**
 * Opens the member's own dating account. One is made for a member who has none, unless `makeAccount`
 * is false: a login without a profile may be about to use the account it already has (issue #331).
 */
export async function restoreSpace({ makeAccount = true } = {}): Promise<SpaceConnection | null> {
  if (!makeAccount && !LAB_ENABLED && !(await myDatingAccount().catch(() => null))) return null;
  let did: string | undefined;
  let spaceUri: string | undefined;
  let isManaged = false;
  let ownAccount: DatingAccount | null = null;
  let fetchHandler: ((path: string, init?: RequestInit) => Promise<Response>) | undefined;
  let home = async (): Promise<string | null> => null;
  if (!LAB_ENABLED && typeof window !== "undefined") {
    const managed = await managedSession();
    if (managed && "state" in managed) ownAccount = managed;
    else if (managed) {
      did = managed.did;
      spaceUri = managed.spaceUri;
      isManaged = true;
      const base = managed.pdsUrl;
      home = async () => base;
      fetchHandler = managedRequest(did);
    }
  }
  if (!did || !fetchHandler) {
    // The member's own account, or one linked in the first months, is open only while this browser
    // holds its owner's permission. Never substitute a new identity for an existing household link.
    const { data: linked } = LAB_ENABLED ? { data: null } : await db().rpc("my_odp_link");
    const linkedDid = typeof linked?.did === "string" ? linked.did : null;
    const wanted = ownAccount?.did ?? linkedDid;
    // A password of their own ends the permission given with the account: they allow it again.
    const maySign = wanted && ownAccount?.state !== "own_password" && (!linkedDid || linkedDid === wanted);
    const session = LAB_ENABLED ? await labSession() : maySign ? await heldPermission(wanted) : null;
    if (session) {
      did = session.did;
      const ownSpace = ownProfileSpaceUri(did);
      if (linked?.space_uri === ownSpace || (ownAccount && !linked)) spaceUri = ownSpace;
      fetchHandler = session.fetchHandler.bind(session);
      home = () => session.getTokenInfo(false).then((info) => homeOrigin(info.aud), () => null);
    }
    if (ownAccount) noteOwnAccountOpen(Boolean(session));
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
    space: new DatingSpace(config, request, {
      origin: settings().appOrigin,
      linked: () => linkedListing(owner),
    }),
    ownerSpace: Boolean(spaceUri),
    managed: isManaged,
    request,
    home,
    own: Boolean(ownAccount),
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

/** Forgets which account was open here, after one was connected or allowed again. */
export function forgetOpenAccount(): void {
  readerCache = null;
  managedCache = null;
  forgetOwnAccount();
}

/** Hands this browser's permission for an account back to its home. Best effort: it also runs out by itself. */
export async function dropPermission(did: string): Promise<void> {
  forgetOpenAccount();
  await (await oauthClient()).revoke(did).catch(() => undefined);
}
