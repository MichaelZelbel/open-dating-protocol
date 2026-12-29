import { type SupabaseClient } from "@supabase/supabase-js";
import { createSpaceSigHeaders } from "@atproto/space";
import { homeFetch } from "../_shared/home-fetch.ts";
import { isOwnListing } from "../_shared/app-origin.ts";
import { ownOrigin } from "../_shared/origins.ts";
import { matchesListingTarget,
  currentHome, ensureOwnerSpace, LISTING_COLLECTION, ownerSpaceGrant, ownerSpaceUri, pdsJson,
  PROFILE_COLLECTION, SpaceRequestError, type Value,
} from "../_shared/owner-spaces.ts";

export type OwnerLink = {
  household_id: string; did: string; profile_uri: string; listing_uri: string;
  author_user_id: string; space_uri: string | null;
  legacy_profile_uri: string | null; legacy_listing_uri: string | null;
  /** Taken off this app, and since when. */
  active?: boolean; last_seen_at?: string;
};
export const LINK_COLUMNS = "household_id,did,profile_uri,listing_uri,author_user_id,space_uri,legacy_profile_uri,legacy_listing_uri,active,last_seen_at";

function recordArgs(did: string, space: string, collection: string, rkey: string) {
  return { space, repo: did, collection, rkey };
}

function missing(error: unknown): boolean {
  return error instanceof SpaceRequestError && ["RecordNotFound", "RepoNotFound", "SpaceNotFound"].includes(error.code);
}

export async function ownRecord(did: string, space: string, collection: string, rkey: string, token: string): Promise<Value | null> {
  try {
    const row = await pdsJson("com.atproto.space.getRecord", token, recordArgs(did, space, collection, rkey));
    if (row.uri !== `${space}/${did}/${collection}/${rkey}` || !row.value ||
        typeof row.value !== "object" || Array.isArray(row.value)) throw new Error("An Open Dating record did not match its address");
    return row.value as Value;
  } catch (error) { if (missing(error)) return null; throw error; }
}

async function writeRecord(did: string, space: string, collection: string, rkey: string, value: Value, token: string) {
  await pdsJson("com.atproto.space.putRecord", token, {}, {
    ...recordArgs(did, space, collection, rkey), record: value, validate: false,
  });
}

async function deleteRecord(did: string, space: string, collection: string, rkey: string, token: string) {
  try { await pdsJson("com.atproto.space.deleteRecord", token, {}, recordArgs(did, space, collection, rkey)); }
  catch (error) { if (!missing(error)) throw error; }
  if (await ownRecord(did, space, collection, rkey, token)) throw new Error("Removed dating record remains readable");
}

/** The profile and this app's listing go; `linked` is the listing its database links to. Other apps' listings stay. */
export async function removeOwnedProfileSource(did: string, token: string, linked: string | null): Promise<void> {
  const space = ownerSpaceUri(did);
  const profileUri = `${space}/${did}/${PROFILE_COLLECTION}/self`;
  const remove: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    if (++pages > 10) throw new Error("Too many listing pages to confirm removal");
    const listed = await pdsJson("com.atproto.space.listRecords", token, { space, repo: did,
      collection: LISTING_COLLECTION, limit: "100", ...(cursor ? { cursor } : {}) }).catch((error: unknown) => {
      if (missing(error)) return { records: [] } as Value;
      throw error;
    });
    if (!Array.isArray(listed.records)) throw new Error("Dating listings could not be confirmed for removal");
    for (const item of listed.records as { rkey?: unknown; value?: Value }[]) {
      if (typeof item.rkey === "string" && /^[234567abcdefghijklmnopqrstuvwxyz]{13}$/.test(item.rkey) &&
          item.value?.$type === LISTING_COLLECTION &&
          isOwnListing(item.value.createdBy, ownOrigin(), linked === `${space}/${did}/${LISTING_COLLECTION}/${item.rkey}`) &&
          matchesListingTarget(item.value.profile, profileUri)) remove.push(item.rkey);
    }
    if (remove.length > 1000) throw new Error("Too many listings to remove safely");
    const next = typeof listed.cursor === "string" ? listed.cursor : undefined;
    if (next && next === cursor) throw new Error("Dating listing cursor did not advance");
    cursor = next;
  } while (cursor);
  for (const key of remove) await deleteRecord(did, space, LISTING_COLLECTION, key, token);
  await deleteRecord(did, space, PROFILE_COLLECTION, "self", token);
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Value;
    return `{${Object.keys(record).sort().map((key) => JSON.stringify(key) + ":" + stable(record[key])).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Read each declared AT blob inside the new owner Space, including legacy lead and video stills. */
export function declaredMedia(record: unknown): { cid: string; size: number }[] {
  const found = new Map<string, number>();
  function visit(value: unknown) {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== "object") return;
    const node = value as Value;
    if (node.$type === "blob") {
      const ref = node.ref as Value | undefined;
      const cid = ref?.["$link"];
      const size = node.size;
      if (typeof cid !== "string" || !/^b[a-z2-7]{30,120}$/.test(cid) ||
          typeof size !== "number" || !Number.isInteger(size) || size < 1 || size > 16 * 1024 * 1024)
        throw new Error("A profile media item is invalid");
      if (found.has(cid) && found.get(cid) !== size) throw new Error("A profile media size is inconsistent");
      found.set(cid, size);
      if (found.size > 24) throw new Error("Too many profile media items");
      return;
    }
    Object.values(node).forEach(visit);
  }
  visit(record);
  return Array.from(found, ([cid, size]) => ({ cid, size }));
}

async function verifyMedia(did: string, space: string, record: Value) {
  const grant = await ownerSpaceGrant(did);
  const { headers } = await createSpaceSigHeaders({
    authorization: `Atproto-Space-Credential ${grant.credential}`,
    audience: did as Parameters<typeof createSpaceSigHeaders>[0]["audience"],
    keypair: grant.keypair,
  });
  for (const { cid, size } of declaredMedia(record)) {
    const query = new URLSearchParams({ space, repo: did, cid });
    const response = await homeFetch(`${currentHome().pdsUrl}/xrpc/com.atproto.space.getBlob?${query}`, {
      headers, redirect: "error", signal: AbortSignal.timeout(20000),
    });
    if (!response.ok || !response.body) throw new Error("Could not confirm a migrated profile media item");
    const reader = response.body.getReader();
    let read = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        read += value.byteLength;
        if (read > size) throw new Error("A migrated media item exceeds its declared size");
      }
      if (read !== size) throw new Error("A migrated media item is incomplete");
    } finally { await reader.cancel().catch(() => {}); }
  }
}

function listingKey(uri: string, did: string): string {
  const prefix = `${currentHome().sharedSpace}/${did}/${LISTING_COLLECTION}/`;
  const key = uri.slice(prefix.length);
  if (!uri.startsWith(prefix) || !/^[234567abcdefghijklmnopqrstuvwxyz]{13}$/.test(key))
    throw new Error("The existing profile listing address is invalid");
  return key;
}

async function loadLink(admin: SupabaseClient, householdId: string): Promise<OwnerLink | null> {
  const { data, error } = await admin.from("odp_profile_links").select(LINK_COLUMNS)
    .eq("household_id", householdId).maybeSingle();
  if (error) throw error;
  return data as OwnerLink | null;
}

export async function moveExistingOwner(
  admin: SupabaseClient, initial: OwnerLink, did: string, userId: string, token: string,
): Promise<void> {
  if (initial.author_user_id !== userId || initial.did !== did) throw new Error("This portable profile belongs to another account");
  if (initial.space_uri && !initial.legacy_profile_uri && !initial.legacy_listing_uri) return;
  const { data: claimId, error: claimError } = await admin.rpc("claim_odp_owner_migration", { p_user_id: userId });
  if (claimError) throw claimError;
  if (!claimId) throw new Error("This profile is already moving to its own Space");
  try {
    const link = await loadLink(admin, initial.household_id);
    if (!link || link.did !== did || link.author_user_id !== userId) throw new Error("The portable profile link changed");
    const space = ownerSpaceUri(did);
    if (link.space_uri === null) {
      // The shared profile is still canonical. Confirm a Cherishly-only policy even if
      // the stable destination already exists before placing any profile data there.
      await ensureOwnerSpace(did, token, true);
      const previousProfile = `${currentHome().sharedSpace}/${did}/${PROFILE_COLLECTION}/self`;
      const previousKey = listingKey(link.listing_uri, did);
      if (link.profile_uri !== previousProfile) throw new Error("The existing profile address is invalid");
      const [profile, listing] = await Promise.all([
        ownRecord(did, currentHome().sharedSpace, PROFILE_COLLECTION, "self", token),
        ownRecord(did, currentHome().sharedSpace, LISTING_COLLECTION, previousKey, token),
      ]);
      if (profile?.$type !== PROFILE_COLLECTION || !Array.isArray(profile.people) ||
          listing?.$type !== LISTING_COLLECTION || !matchesListingTarget(listing.profile, previousProfile) ||
          !isOwnListing(listing.createdBy, ownOrigin(), true)) throw new Error("The original profile and listing could not be confirmed");
      const nextListing = { ...listing, profile: `${space}/${did}/${PROFILE_COLLECTION}/self`, createdBy: ownOrigin() };
      // Record content-addressed blob references at the same PDS, then verify access from the
      // new Space before removing the original reference.
      await writeRecord(did, space, PROFILE_COLLECTION, "self", profile, token);
      await writeRecord(did, space, LISTING_COLLECTION, previousKey, nextListing, token);
      const [savedProfile, savedListing] = await Promise.all([
        ownRecord(did, space, PROFILE_COLLECTION, "self", token),
        ownRecord(did, space, LISTING_COLLECTION, previousKey, token),
      ]);
      if (stable(savedProfile) !== stable(profile) || stable(savedListing) !== stable(nextListing))
        throw new Error("The complete moved profile could not be confirmed");
      await verifyMedia(did, space, profile);
      // Make sure none of the source fields changed while the copy was in flight.
      const [sourceProfile, sourceListing] = await Promise.all([
        ownRecord(did, currentHome().sharedSpace, PROFILE_COLLECTION, "self", token),
        ownRecord(did, currentHome().sharedSpace, LISTING_COLLECTION, previousKey, token),
      ]);
      if (stable(sourceProfile) !== stable(profile) || stable(sourceListing) !== stable(listing))
        throw new Error("The original profile changed during the move. Retry to use its latest version.");
      const { data: linked, error } = await admin.rpc("relink_odp_owner_space", {
        p_household_id: link.household_id, p_user_id: userId, p_did: did,
        p_old_profile: link.profile_uri, p_old_listing: link.listing_uri, p_space: space,
        p_listing: `${space}/${did}/${LISTING_COLLECTION}/${previousKey}`,
      });
      if (error) throw error;
      if (linked !== true) throw new Error("The portable profile changed before relinking");
      link.space_uri = space;
      link.legacy_profile_uri = previousProfile;
      link.legacy_listing_uri = initial.listing_uri;
    }
    if (link.space_uri !== space) throw new Error("Wrong owned profile Space");
    if (link.legacy_profile_uri || link.legacy_listing_uri) {
      if (link.legacy_profile_uri !== `${currentHome().sharedSpace}/${did}/${PROFILE_COLLECTION}/self` ||
          !link.legacy_listing_uri) throw new Error("An old profile address is invalid");
      const oldKey = listingKey(link.legacy_listing_uri, did);
      const newKey = link.listing_uri.split("/").at(-1);
      const profile = await ownRecord(did, space, PROFILE_COLLECTION, "self", token);
      if (!profile || !newKey || !await ownRecord(did, space, LISTING_COLLECTION, newKey, token))
        throw new Error("The moved profile could not be confirmed before cleaning up the old copy");
      await deleteRecord(did, currentHome().sharedSpace, LISTING_COLLECTION, oldKey, token);
      await deleteRecord(did, currentHome().sharedSpace, PROFILE_COLLECTION, "self", token);
      const { error } = await admin.from("odp_profile_links").update({
        legacy_listing_uri: null, legacy_profile_uri: null,
      }).eq("household_id", link.household_id).eq("did", did).eq("space_uri", space);
      if (error) throw error;
    }
  } finally {
    const { error } = await admin.rpc("finish_odp_owner_migration", { p_user_id: userId, p_claimed: claimId });
    if (error) console.error("Could not release the owner Space migration claim", error);
  }
}

export async function migrateManagedLink(
  admin: SupabaseClient, householdId: string, userId: string, did: string, token: string,
) {
  const link = await loadLink(admin, householdId);
  if (!link || link.did !== did || link.author_user_id !== userId)
    throw new Error("No managed portable link exists for that profile");
  await moveExistingOwner(admin, link, did, userId, token);
}
