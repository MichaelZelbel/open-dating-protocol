import { APP_ID } from "../_shared/settings.ts";
import { ownerSpaceUri, type ProfileReadIdentity } from "../_shared/owner-spaces.ts";
import { assertPublicDns, readJsonLimited, safeRemoteBase } from "./security.ts";

export type ProfileHome = {
  accounts: string;
  hosts: string[];
  appId: string;
  token: string;
  webhookToken?: string;
  allowExamples: boolean;
  identity: ProfileReadIdentity;
};

export type DirectoryEvent = {
  seq: number;
  profileId: string;
} & ({ removed: true } | { removed: false; did: string; spaceUri: string });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PLC = /^did:plc:[a-z2-7]{24}$/;
const LIMIT = 100;

export class ProfileHostMismatch extends Error {}

/** Configure explicitly trusted homes. Never accept a feed URL or credential from a browser. */
export function profileHomes(raw: string | undefined): ProfileHome[] {
  if (!raw) return [];
  let source: unknown;
  try { source = JSON.parse(raw); }
  catch { throw new Error("Open Dating homes configuration is not valid JSON"); }
  if (!Array.isArray(source)) throw new Error("Invalid Open Dating homes");
  const result = source.map((value) => {
    if (!value || typeof value !== "object" || typeof value.accounts !== "string" ||
        typeof value.appId !== "string" || !APP_ID.test(value.appId) ||
        typeof value.feedToken !== "string" || !/^[A-Za-z0-9._~-]{20,500}$/.test(value.feedToken) ||
        (value.webhookToken !== undefined && (typeof value.webhookToken !== "string" ||
          !/^[A-Za-z0-9._~-]{32,500}$/.test(value.webhookToken))) ||
        (value.allowExamples !== undefined && typeof value.allowExamples !== "boolean") ||
        !Array.isArray(value.pdsOrigins) || value.pdsOrigins.length === 0 ||
        !value.appJwk || value.appJwk.kty !== "EC" || value.appJwk.crv !== "P-256" ||
        typeof value.appJwk.d !== "string" || typeof value.appJwk.kid !== "string")
      throw new Error("Invalid Open Dating home configuration");
    const accounts = safeRemoteBase(value.accounts).origin;
    const hosts = value.pdsOrigins.map((url: unknown) => {
      if (typeof url !== "string") throw new Error("Invalid Open Dating PDS origin");
      return safeRemoteBase(url).origin;
    });
    const clientId = `${accounts}/v1/apps/${value.appId}/client-metadata.json`;
    return { accounts, hosts, appId: value.appId, token: value.feedToken, webhookToken: value.webhookToken,
      allowExamples: value.allowExamples === true, identity: { clientId, jwk: value.appJwk } };
  });
  if (new Set(result.map((item) => item.accounts)).size !== result.length)
    throw new Error("Open Dating homes must use distinct account origins");
  const webhooks = result.flatMap((item) => item.webhookToken ? [item.webhookToken] : []);
  if (new Set(webhooks).size !== webhooks.length)
    throw new Error("Open Dating homes must use distinct webhook tokens");
  return result;
}

export function checkedProfileHost(home: ProfileHome, resolved: string): string {
  const host = safeRemoteBase(resolved).origin;
  if (!home.hosts.includes(host))
    throw new ProfileHostMismatch("Profile is hosted outside this home's configured PDS origins");
  return host;
}

export function directoryEvents(body: unknown, after: number, appId: string): DirectoryEvent[] {
  const page = body as { clientId?: unknown; cursor?: unknown; events?: unknown } | null;
  if (!page || page.clientId !== appId || !Array.isArray(page.events) || page.events.length > LIMIT)
    throw new Error("Invalid Open Dating profile directory");
  let cursor = after;
  const events = page.events.map((event): DirectoryEvent => {
    if (!event || !Number.isSafeInteger(event.seq) || event.seq <= cursor ||
        typeof event.profileId !== "string" || !UUID.test(event.profileId) ||
        (event.removed !== true && event.removed !== false)) throw new Error("Invalid Open Dating profile event");
    cursor = event.seq;
    if (event.removed) {
      if (event.did !== undefined || event.spaceUri !== undefined)
        throw new Error("Removed profile event includes a private address");
      return { seq: cursor, profileId: event.profileId, removed: true };
    }
    if (typeof event.did !== "string" || !PLC.test(event.did) || event.spaceUri !== ownerSpaceUri(event.did))
      throw new Error("Profile event does not use the owner's canonical Space");
    return { seq: cursor, profileId: event.profileId, removed: false, did: event.did, spaceUri: event.spaceUri };
  });
  if (page.cursor !== cursor) throw new Error("Invalid Open Dating profile directory cursor");
  return events;
}

export async function readDirectory(home: ProfileHome, after: number): Promise<DirectoryEvent[]> {
  await assertPublicDns(new URL(home.accounts).hostname);
  const query = new URLSearchParams({ after: String(after), limit: String(LIMIT) });
  const response = await fetch(`${home.accounts}/v1/profile-directory?${query}`, {
    headers: { authorization: `Bearer ${home.token}` }, signal: AbortSignal.timeout(8000), redirect: "error",
  });
  if (!response.ok) throw new Error(`Profile directory unavailable (${response.status})`);
  return directoryEvents(await readJsonLimited(response), after, home.appId);
}
