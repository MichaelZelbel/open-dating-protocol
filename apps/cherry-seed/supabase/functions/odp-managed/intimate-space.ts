import { P256Keypair } from "@atproto/crypto";
import { createSpaceSigHeaders } from "@atproto/space";
import { homeFetch } from "../_shared/home-fetch.ts";
import {
  appIdentity, currentHome, ownAppId, ownerSpaceUri, pdsJson, signAttestation, SpaceRequestError, withHome,
  type HomeEndpoints, type Value,
} from "../_shared/owner-spaces.ts";

const SPACE_TYPE = "com.opendatingprotocol.intimateSpace";
const COLLECTION = "com.opendatingprotocol.intimateProfile";
const POLICY_TYPE = "com.atproto.managedspace.policy";
const PERSONAL_POLICY_TYPE = "com.atproto.personalspace.policy";
/** The home's own account service manages the shared intimate Spaces of its members. */
const manager = () => `did:web:${new URL(currentHome().accounts).host}#odp-intimate`;
const RKEY = "self";
const CID = /^b[a-z2-7]{30,120}$/;
const SPACE_KEY = /^intimate-[a-f0-9]{32}$/;

export type IntimateSettings = {
  tags: string[];
  show: boolean;
  visibility: "nobody" | "matches" | "reciprocal";
  appIds: string[];
};
export type TagLabel = { id: string; label: string };

export function newIntimateSpaceUri(did: string): string {
  return intimateSpaceUri(did, `intimate-${crypto.randomUUID().replaceAll("-", "")}`);
}

export function emptyIntimateSettings(): IntimateSettings {
  return { tags: [], show: false, visibility: "nobody", appIds: [ownAppId()] };
}

export function intimateSettings(value: unknown, previousApps = [ownAppId()]): IntimateSettings | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { tags, show, visibility, appIds = previousApps } = value as Value;
  if (!Array.isArray(tags) || tags.length > 30 || !tags.every((tag) => typeof tag === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(tag)) ||
      new Set(tags).size !== tags.length || typeof show !== "boolean" ||
      (visibility !== "nobody" && visibility !== "matches" && visibility !== "reciprocal") ||
      !Array.isArray(appIds) || appIds.length > 32 ||
      !appIds.every((app) => typeof app === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(app)) ||
      new Set(appIds).size !== appIds.length) return null;
  return { tags: [...tags], show, visibility, appIds: [...appIds].sort() };
}

export function intimateSpaceUri(did: string, skey: string): string {
  ownerSpaceUri(did); // The DID must be valid before using it in an AT record address.
  if (!SPACE_KEY.test(skey)) throw new Error("Invalid intimate Space key");
  return `at:space/${did}/${SPACE_TYPE}/${skey}`;
}

function spaceKey(did: string, space: string): string {
  const skey = space.split("/").at(-1) ?? "";
  if (intimateSpaceUri(did, skey) !== space) throw new Error("Wrong intimate Space address");
  return skey;
}

function recordArgs(did: string, space: string) {
  spaceKey(did, space);
  return { space, repo: did, collection: COLLECTION, rkey: RKEY };
}

function absent(error: unknown): boolean {
  return error instanceof SpaceRequestError && ["SpaceNotFound", "RepoNotFound", "RecordNotFound"].includes(error.code);
}

function intimatePolicy(visibility: IntimateSettings["visibility"]): Value {
  return visibility === "nobody" ? { $type: PERSONAL_POLICY_TYPE } : { $type: POLICY_TYPE, managingApp: manager() };
}

function verifiedPolicy(value: unknown, visibility: IntimateSettings["visibility"]): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { $type, managingApp } = value as Value;
  return visibility === "nobody" ? $type === PERSONAL_POLICY_TYPE : $type === POLICY_TYPE && managingApp === manager();
}

async function readPolicy(did: string, space: string, token: string): Promise<unknown> {
  spaceKey(did, space);
  const result = await pdsJson("com.atproto.space.getSpace", token, { space });
  if (result.space !== space) throw new Error("Wrong intimate Space returned by the PDS");
  return result.policy;
}

async function ensureIntimatePolicy(did: string, space: string, token: string,
  visibility: IntimateSettings["visibility"]): Promise<void> {
  // Never write data to a previously used Space, even if it still has the expected policy.
  const made = await pdsJson("com.atproto.space.createSpace", token, {}, {
    spaceType: SPACE_TYPE, skey: spaceKey(did, space), policy: intimatePolicy(visibility),
  });
  if (made.space !== space) throw new Error("Wrong intimate Space created by the PDS");
  if (!verifiedPolicy(await readPolicy(did, space, token), visibility)) throw new Error("Intimate Space policy was not confirmed");
}

type IntimateRecord = { cid: string; settings: IntimateSettings; tagLabels: TagLabel[] };

function readRecord(did: string, space: string, data: Value): IntimateRecord {
  const args = recordArgs(did, space);
  if (data.uri !== `${space}/${did}/${args.collection}/${args.rkey}` || typeof data.cid !== "string" || !CID.test(data.cid) ||
      !data.value || typeof data.value !== "object" || Array.isArray(data.value)) throw new Error("Wrong intimate record returned by the PDS");
  const value = data.value as Value;
  const settings = value.$type === COLLECTION && Array.isArray(value.appIds) && intimateSettings(value);
  if (!settings || Object.keys(value).length !== 6 || !validLabels(settings.tags, value.tagLabels))
    throw new Error("Malformed intimate record");
  return { cid: data.cid, settings, tagLabels: value.tagLabels };
}

function validLabels(tags: string[], labels: unknown): labels is TagLabel[] {
  return Array.isArray(labels) && labels.length === tags.length && labels.every((entry, index) =>
    entry && Object.keys(entry).length === 2 && entry.id === tags[index] && typeof entry.label === "string" && entry.label.trim().length > 0 &&
    new TextEncoder().encode(entry.label).length <= 120);
}

export async function readOwnIntimateSpace(did: string, space: string, token: string): Promise<IntimateRecord | null> {
  try {
    const policy = await readPolicy(did, space, token);
    const record = readRecord(did, space, await pdsJson("com.atproto.space.getRecord", token, recordArgs(did, space)));
    if (!verifiedPolicy(policy, record.settings.visibility)) throw new Error("The intimate Space does not have its required policy");
    return record;
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
}

export async function writeIntimateSpace(did: string, space: string, token: string, settings: IntimateSettings,
  tagLabels: TagLabel[]): Promise<string> {
  if (!validLabels(settings.tags, tagLabels)) throw new Error("Intimate tag labels did not match the catalogue");
  await ensureIntimatePolicy(did, space, token, settings.visibility);
  const written = await pdsJson("com.atproto.space.putRecord", token, {}, {
    ...recordArgs(did, space), record: { $type: COLLECTION, ...settings, tagLabels }, validate: false,
  });
  const saved = await readOwnIntimateSpace(did, space, token);
  if (!saved || written.cid !== saved.cid || JSON.stringify(saved.settings) !== JSON.stringify(settings) ||
      saved.tagLabels.some(({ id, label }, index) => tagLabels[index]?.id !== id || tagLabels[index]?.label !== label))
    throw new Error("Intimate record could not be confirmed");
  return saved.cid;
}

export async function removeIntimateSpaceRecord(did: string, space: string, token: string): Promise<void> {
  const args = recordArgs(did, space);
  try { await pdsJson("com.atproto.space.deleteRecord", token, {}, args); }
  catch (error) { if (!absent(error)) throw error; }
  const removalUnconfirmed = await pdsJson("com.atproto.space.getRecord", token, args).catch((error: unknown) => {
    if (absent(error)) return null;
    throw error;
  });
  if (removalUnconfirmed !== null) throw new Error("Intimate record was not removed");
  await pdsJson("com.atproto.space.deleteSpace", token, {}, { space }).catch((error: unknown) => {
    if (!absent(error)) throw error;
  });
}

/** Match reads require a proof from the reader's account as well as Cherishly's app key. */
export async function readMatchedIntimateTags(did: string, space: string, expectedCid: string, readerToken: string,
  ownerHome: HomeEndpoints = currentHome()): Promise<string[] | null> {
  const args = recordArgs(did, space);
  if (!CID.test(expectedCid)) return null;
  // The reader proves membership at the reader's own home; the record is read at the owner's.
  const identity = withHome(ownerHome, appIdentity);
  const [keypair, delegation, clientAttestation] = await Promise.all([
    P256Keypair.create(), pdsJson("com.atproto.space.getDelegationToken", readerToken, { space }),
    signAttestation(did, identity.jwk, Date.now(), identity.clientId),
  ]);
  if (typeof delegation.token !== "string" || !delegation.token) throw new Error("Intimate reader delegation was not issued");
  const auth = await homeFetch(`${ownerHome.pdsUrl}/xrpc/com.atproto.space.authorizeSpaceSync`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ space, credentialKey: keypair.did(), delegationToken: delegation.token, clientAttestation }),
    redirect: "error", signal: AbortSignal.timeout(8000),
  });
  if (auth.status === 401 || auth.status === 403 || auth.status === 404) return null;
  if (!auth.ok) throw new Error("Intimate reader could not be authorized");
  const grant = await auth.json() as Value;
  if (typeof grant.credential !== "string" || !grant.credential) return null;
  const { headers } = await createSpaceSigHeaders({
    authorization: `Atproto-Space-Credential ${grant.credential}`,
    audience: did as Parameters<typeof createSpaceSigHeaders>[0]["audience"], keypair,
  });
  const { rkey, ...collection } = args;
  const response = await homeFetch(`${ownerHome.pdsUrl}/xrpc/com.atproto.space.listRecords?${new URLSearchParams({ ...collection, limit: "2" })}`, {
    headers, redirect: "error", signal: AbortSignal.timeout(8000),
  });
  if (response.status === 401 || response.status === 403 || response.status === 404) return null;
  if (!response.ok) throw new Error("Intimate record is not readable");
  const page = await response.json() as { records?: Value[]; cursor?: string };
  const item = page.records?.[0];
  if (page.cursor || page.records?.length !== 1 || item?.rkey !== rkey || item.collection !== args.collection) return null;
  const record = readRecord(did, space, { ...item, uri: `${space}/${did}/${args.collection}/${rkey}` });
  return record.cid === expectedCid && record.settings.visibility !== "nobody" && record.settings.appIds.includes(ownAppId())
    ? record.settings.tags : null;
}
