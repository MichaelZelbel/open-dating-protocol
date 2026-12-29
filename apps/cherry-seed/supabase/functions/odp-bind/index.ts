import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { P256Keypair } from "@atproto/crypto";
import { createSpaceSigHeaders } from "@atproto/space";
import {
  assertPublicDns,
  fetchCheckedJson,
  labMode,
  ODP_BIND_ORIGIN,
  readJsonLimited,
  safeRemoteBase,
} from "./security.ts";
import { acceptedOrigin, ownOrigin } from "../_shared/origins.ts";
import { isOwnListing } from "../_shared/app-origin.ts";
import { readJsonObject } from "../_shared/request-json.ts";
import {
  BlobMismatch,
  checkedBlobResponse,
  exactly,
  memberAddress,
  verifiedBytes,
  verifiedResponse,
} from "./blob-hash.ts";
import { fetchProfileBlob, type ProfileBlob } from "./blob-fetch.ts";
import { projectFeedEvents } from "./feed.ts";
import {
  checkedProfileHost,
  profileHomes,
  ProfileHostMismatch,
  readDirectory,
  type ProfileHome,
} from "./homes.ts";
import { joinedMemberAppearsLater, ownerMemberIndex } from "./member-mapping.ts";
import {
  capAge,
  capTerms,
  capText,
  householdText,
  LIMITS,
  listingFields,
  listingMeet,
  personFields,
  newPersonName,
  personUpdate,
} from "./caps.ts";
import { rightCreator, sampleSource } from "./samples.ts";
import {
  appIdentity,
  isDatingSpaceUri,
  matchesListingTarget,
  normalizeConfiguredSpaceUri,
  ownerSpaceGrant,
  ownerSpaceUri,
  SpaceRequestError,
  withHome,
  type ProfileReadIdentity,
} from "../_shared/owner-spaces.ts";
import { HomeBusy, homeFetch, refuseWhenBusy } from "../_shared/home-fetch.ts";
import { homeById, homeConfig } from "../_shared/homes.ts";
import {
  accountHomes,
  appHome,
  connectAccount,
  refusedConnection,
} from "./connect-account.ts";
import { sharedSpaceEndpoints } from "./shared-home.ts";
import { didDocument, repoHost } from "../_shared/did-document.ts";
import { oneOfSecrets, sameSecret } from "../_shared/same-secret.ts";
import { appName } from "../_shared/settings.ts";
import {
  feedToken as feedTokenSecret,
  profileHomesSecret,
  webhookToken,
} from "../_shared/settings.ts";
import {
  allowSampleRead,
  buildManifest,
  MAX_IMAGES,
  MAX_VIDEOS,
  MediaRefusal,
  NOT_A_SAMPLE,
  pickSampleBlob,
  readMediaPath,
  readRange,
  sampleMediaRows,
  type DeclaredBlob,
  type HouseholdRow,
  type LinkRow,
  type MediaRow,
  type MediaTarget,
  type SampleRow,
} from "./sample-media.ts";
import {
  gatePictures,
  mayServe,
  mediaItems,
  namedPicture,
  namedVideo,
  pickOwnedBlob,
  pictureManifest,
} from "./pictures.ts";

/** The home that holds the shared Space (legacy links, samples): the public home when one is known, else the primary. Member placement is separate. */
const sharedSpaceHome = () => sharedSpaceEndpoints(homeConfig());
const PROFILE = "com.opendatingprotocol.profile";
const LISTING = "com.opendatingprotocol.listing";
const cors = {
  "access-control-allow-origin": ODP_BIND_ORIGIN,
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS",
  "content-type": "application/json",
};

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: cors });

function spaceUri(): string {
  const value = normalizeConfiguredSpaceUri(
    Deno.env.get("ODP_SPACE_URI") ?? sharedSpaceHome().sharedSpace,
  );
  if (!isDatingSpaceUri(value)) throw new Error("Open Dating Protocol Space is not configured");
  return value;
}

function delegationIssuer(token: string, space: string): string {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Invalid AT delegation token");
  const json = atob(parts[1]!.replaceAll("-", "+").replaceAll("_", "/"));
  const payload = JSON.parse(json) as { iss?: unknown; sub?: unknown; exp?: unknown };
  if (
    payload.sub !== space ||
    typeof payload.iss !== "string" ||
    !(
      /^did:plc:[a-z2-7]{24}$/.test(payload.iss) ||
      /^did:web:[a-zA-Z0-9.%-]+(?::[a-zA-Z0-9._%-]+)*$/.test(payload.iss)
    )
  )
    throw new Error("Delegation token is for another Space");
  if (typeof payload.exp !== "number" || payload.exp <= Date.now() / 1000)
    throw new Error("Delegation token expired");
  return payload.iss;
}

/** What the shared Space's home lets this server read for the member whose token this is; null when it refuses. */
async function memberSpaceGrant(
  space: string,
  delegationToken: string,
): Promise<{ credential: string; keypair: P256Keypair } | null> {
  const keypair = await P256Keypair.create();
  const response = await homeFetch(
    `${sharedSpaceHome().pdsUrl}/xrpc/com.atproto.space.authorizeSpaceSync`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ space, credentialKey: keypair.did(), delegationToken }),
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    },
  );
  if (!response.ok) return null;
  const { credential } = await readJsonLimited<{ credential?: string }>(response);
  if (!credential) throw new Error("Space authority returned no credential");
  return { credential, keypair };
}

/** Use the existing client for configured homes, and checked-address TLS for discovered PDSes. */
async function requestAtJson(url: string, options: { headers?: HeadersInit; body?: string }) {
  const target = new URL(url);
  if (!configuredProtocolHost(target.origin)) {
    const response = await fetchCheckedJson(target, options);
    await refuseWhenBusy(response);
    return response;
  }
  if (options.body === undefined) await assertPublicDns(target.hostname);
  return await homeFetch(target, {
    ...options,
    method: options.body === undefined ? "GET" : "POST",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
}

function configuredProtocolHost(origin: string): boolean {
  return labMode() ||
    homeConfig().homes.some((home) => home.pdsUrl === origin) ||
    verifiedHomes().some((home) => home.hosts.includes(origin));
}

const grantAtHome = (did: string, host: string, identity: ProfileReadIdentity) =>
  ownerSpaceGrant(did, host, identity, requestAtJson);

async function requireAtRecord(
  did: string,
  collection: string,
  space: string,
  credential: string,
  keypair: P256Keypair,
  repoHost: string,
): Promise<{ rkey: string; value: Record<string, unknown> }[]> {
  const q = new URLSearchParams({ space, repo: did, collection, limit: "100" });
  const { headers } = await createSpaceSigHeaders({
    authorization: `Atproto-Space-Credential ${credential}`,
    audience: did as Parameters<typeof createSpaceSigHeaders>[0]["audience"],
    keypair,
  });
  const base = safeRemoteBase(repoHost);
  const response = await requestAtJson(`${base.origin}/xrpc/com.atproto.space.listRecords?${q}`, {
    headers,
  });
  if (!response.ok) {
    const error: { error?: string } = await readJsonLimited<{ error?: string }>(response).catch(
      () => ({}),
    );
    if (error.error === "RepoNotFound" || error.error === "RecordNotFound") return [];
    throw new SpaceRequestError(response.status, error.error ?? "", "record verification");
  }
  const result = await readJsonLimited<{
    records?: { rkey: string; value: Record<string, unknown> }[];
  }>(response);
  return result.records ?? [];
}

/**
 * Cherishly's identity at the home that keeps this account: the home recorded on the account's row,
 * not guessed from where its identity record points. An account that is its owner's own (Cherishly did
 * not create it, or its owner chose a password of their own) may move without Cherishly knowing, so
 * there the home it is on now decides.
 */
async function identityOf(
  admin: SupabaseClient,
  did: string,
  host: string,
): Promise<ProfileReadIdentity> {
  const { data, error } = await admin
    .from("odp_managed_accounts")
    .select("home,own_password_at")
    .eq("did", did)
    .maybeSingle();
  if (error) throw error;
  if (!data || data.own_password_at)
    return withHome(appHome(homeConfig(), host).endpoints, appIdentity);
  const home = homeById(homeConfig(), data.home as string);
  // The account's identity record must still point at the home Cherishly put it on: this key is
  // never presented to a server the record was repointed to.
  if (home.pdsUrl !== host)
    throw new ProfileHostMismatch("Profile is hosted outside its recorded home");
  return withHome(home.endpoints, appIdentity);
}

type Linked = { household_id: string; did: string; listing_uri: string; space_uri?: string | null };
// The one who linked it; null once that account was deleted (the column is `on delete set null`).
type AuthoredLink = Linked & { author_user_id: string | null };
const LINK_FIELDS = "household_id,did,listing_uri,space_uri";
type Value = Record<string, unknown>;
const string = (value: unknown, fallback = "") => (typeof value === "string" ? value : fallback);
function validTiming(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const t = value as Value;
  if (t["kind"] === "open") return true;
  if (t["kind"] === "now")
    return typeof t["until"] === "string" && Number.isFinite(Date.parse(t["until"]));
  if (t["kind"] === "window")
    return (
      typeof t["from"] === "string" &&
      typeof t["to"] === "string" &&
      Number.isFinite(Date.parse(t["from"])) &&
      Number.isFinite(Date.parse(t["to"])) &&
      Date.parse(t["from"]) < Date.parse(t["to"])
    );
  return false;
}
function validRoster(value: unknown): value is Value[] {
  if (!Array.isArray(value) || !value.length) return false;
  const keys = value.map((person) =>
    person && typeof person === "object" ? person.memberKey : null,
  );
  return (
    keys.every((key) => typeof key === "string" && key.length > 0 && key.length <= 80) &&
    new Set(keys).size === keys.length
  );
}
async function memberKey(id: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id)));
  return "c-" + [...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function reconcileMembers(
  admin: SupabaseClient,
  householdId: string,
  source: Value[],
  /** which person of the profile the signed-in member said they are */
  owner?: { personId: string; key: string },
): Promise<boolean> {
  const { data: people, error: peopleError } = await admin
    .from("people")
    .select("id,name,age,position,joined")
    .eq("household_id", householdId)
    .order("position")
    .order("id");
  if (peopleError) throw peopleError;
  const { data: links, error: linksError } = await admin
    .from("odp_member_links")
    .select("person_id,member_key")
    .eq("household_id", householdId);
  if (linksError) throw linksError;
  const byKey = new Map(
    (links ?? []).map((item) => [item.member_key as string, item.person_id as string]),
  );
  if (owner && !byKey.has(owner.key)) byKey.set(owner.key, owner.personId);
  const used = new Set<string>();
  const sourceKeys = new Set<string>();
  for (let index = 0; index < source.length; index++) {
    const item = source[index]!;
    const key = string(item["memberKey"]);
    if (!key || key.length > 80 || sourceKeys.has(key))
      throw new Error("Space profile has invalid member identities");
    sourceKeys.add(key);
    let person = (people ?? []).find((row) => row.id === byKey.get(key));
    if (!person)
      for (const row of people ?? []) {
        if (!used.has(row.id) && key === (await memberKey(row.id))) {
          person = row;
          break;
        }
      }
    // An unjoined local person may be matched by biography. Joined identities require a key.
    if (!person) {
      const same = (people ?? []).filter(
        (row) =>
          !row.joined &&
          !used.has(row.id) &&
          row.name === item["name"] &&
          (item["age"] === undefined || row.age === item["age"]),
      );
      if (same.length > 1) throw new Error("Ambiguous member identity; owner mapping required");
      if (same.length === 1) person = same[0];
    }
    if (!person) {
      for (const row of people ?? []) {
        if (used.has(row.id) || !row.joined) continue;
        const rowKey = await memberKey(row.id);
        const linkedKey = [...byKey].find(([, personId]) => personId === row.id)?.[0];
        const future = joinedMemberAppearsLater(source, index, [rowKey, linkedKey]);
        if (!future)
          throw new Error("Could not safely map AT profile members to Cherishly members");
      }
      const id = `p_odp_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
      const genders = capTerms(item["genders"], LIMITS.genders);
      const { error } = await admin.from("people").insert({
        id,
        household_id: householdId,
        position: index,
        name: newPersonName(item["name"]),
        age: capAge(item["age"]),
        genders: genders.length ? genders : ["Another word"],
        joined: false,
        verified: false,
      });
      if (error) throw error;
      person = { id, name: string(item["name"]), age: item["age"], position: index, joined: false };
    }
    used.add(person.id);
    const { error: mappingError } = await admin.from("odp_member_links").upsert(
      {
        person_id: person.id,
        household_id: householdId,
        member_key: key,
      },
      { onConflict: "person_id" },
    );
    if (mappingError) throw mappingError;
    const { error: positionError } = await admin
      .from("people")
      .update({ position: index })
      .eq("id", person.id);
    if (positionError) throw positionError;
  }
  let removedJoined = false;
  for (const person of people ?? []) {
    if (used.has(person.id)) continue;
    if (person.joined) {
      removedJoined = true;
      continue;
    }
    const { error } = await admin.from("people").delete().eq("id", person.id);
    if (error) throw error;
  }
  return !removedJoined;
}

async function inactivateLink(admin: SupabaseClient, link: Linked): Promise<void> {
  const { error } = await admin.rpc("inactivate_odp_profile_if_current", {
    p_household_id: link.household_id,
    p_listing_uri: link.listing_uri,
  });
  if (error) throw error;
}

/**
 * This app's own listing among those in an account: the one with its address, else the one signed the old
 * way that its database already links to. The other listings are other apps'.
 */
function ownListing<T extends { rkey: string; value: Value }>(
  listings: T[],
  base: string,
  linked: string | undefined,
): T | undefined {
  const own = (isLinked: (rkey: string) => boolean) =>
    listings.find(({ rkey, value }) =>
      isOwnListing(value["createdBy"], ownOrigin(), isLinked(rkey)),
    );
  return own(() => false) ?? own((rkey) => `${base}/${rkey}` === linked);
}

async function projectLink(
  admin: SupabaseClient,
  link: Linked,
  space: string,
  credential: string,
  keypair: P256Keypair,
): Promise<void> {
  if (link.space_uri && (link.space_uri !== space || space !== ownerSpaceUri(link.did)))
    throw new Error("Wrong profile Space for this projection");
  // A fictional sample reads from the one identity the server-side allowlist holds for it, and
  // from no other. A link pointed anywhere else is purged rather than shown.
  const { data: registered, error: sourceError } = await admin
    .from("odp_sample_sources")
    .select("did")
    .eq("household_id", link.household_id)
    .maybeSingle();
  if (sourceError) throw sourceError;
  const { sample, purge } = sampleSource(registered?.did as string | null, link.did);
  if (purge) {
    await inactivateLink(admin, link);
    return;
  }
  const host = await repoHost(link.did);
  const [profiles, listings] = await Promise.all([
    requireAtRecord(link.did, PROFILE, space, credential, keypair, host),
    requireAtRecord(link.did, LISTING, space, credential, keypair, host),
  ]);
  const profile = profiles.find((item) => item.rkey === "self")?.value;
  const listing = listings.find((item) => link.listing_uri.endsWith(`/${item.rkey}`))?.value;
  // Who the listing wants to meet, in the words Cherishly stores ("anyone" is every word for a
  // person). A listing naming no audience Cherishly can store is unreadable, like a bad timing.
  const meet = listingMeet(listing);
  const readable = Boolean(
    profile?.["$type"] === PROFILE &&
    validRoster(profile["people"]) &&
    listing?.["$type"] === LISTING &&
    typeof listing["status"] === "string" &&
    matchesListingTarget(listing["profile"], `${space}/${link.did}/${PROFILE}/self`) &&
    rightCreator(sample, listing["createdBy"]) &&
    validTiming(listing["timing"]) &&
    meet.length > 0,
  );
  if (!readable) {
    await inactivateLink(admin, link);
    return;
  }
  const actual = await admin
    .from("odp_profile_links")
    .select("household_id,active")
    .eq("household_id", link.household_id)
    .eq("listing_uri", link.listing_uri)
    .maybeSingle();
  if (actual.error) throw actual.error;
  if (!actual.data) return;
  const { data: ownListings, error: ownListingsError } = await admin
    .from("listings")
    .select("id,status")
    .eq("household_id", link.household_id)
    .is("retired_at", null)
    .limit(1);
  if (ownListingsError) throw ownListingsError;
  const ownListing = ownListings?.[0];
  // A good record that is switched off is hidden, never emptied: its owner may show it again, and what
  // is here is what they edit until then.
  const on = listing!["status"] === "on";
  if (!on) {
    const hidden = await admin.rpc("hide_odp_profile", { p_household_id: link.household_id });
    if (hidden.error) throw hidden.error;
  }
  // Switched off here alone since the last refresh (by the member's assistant, or because somebody left
  // the profile): the record does not say so yet, and a refresh never shows it again by itself.
  const offHere = !sample && actual.data.active === true && ownListing?.status === "off";
  const shown = on && !offHere;
  const p = profile!;
  const l = listing!;
  let cover: { cover_revision: string | null; cover_kind: string | null } | undefined;
  if (link.space_uri) {
    cover = { cover_revision: null, cover_kind: null };
    try {
      const lead = pickOwnedBlob(p, "image", 0);
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(lead.blob.cid));
      cover = {
        cover_revision: [...new Uint8Array(digest)]
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join(""),
        cover_kind: lead.kind,
      };
    } catch (error) {
      if (!(error instanceof MediaRefusal)) throw error;
    }
    // The check starts when a picture or video is first seen here, so one the owner has just saved
    // is already queued before anyone asks for it. A gate that cannot answer never fails the sync.
    if (!sample) {
      try {
        await gatePictures(admin, link.household_id, mediaItems(p), { complete: true });
      } catch (error) {
        console.error("Pictures could not be noted", error);
      }
    }
  }
  const sourcePeople = Array.isArray(p["people"]) ? (p["people"] as Value[]) : [];
  const { data: departedKeys, error: departedError } = await admin.rpc("odp_departed_keys", {
    p_household_id: link.household_id,
  });
  if (departedError) throw departedError;
  if (
    sourcePeople.some((member) =>
      ((departedKeys as string[]) ?? []).includes(string(member["memberKey"])),
    )
  ) {
    await inactivateLink(admin, link);
    return;
  }
  if (!(await reconcileMembers(admin, link.household_id, sourcePeople))) {
    await inactivateLink(admin, link);
    return;
  }
  const kind = ["single", "couple", "group"].includes(string(p["kind"]))
    ? string(p["kind"])
    : "single";
  // Every word is cut to the sizes a peer home's profile is cut to (caps.ts).
  const { error: householdError } = await admin
    .from("households")
    .update({
      kind,
      display_name: capText(p["displayName"], LIMITS.displayName),
      ...householdText(p),
      picture: "",
      picture_kind: "none",
      // A sample never claims to be verified and never stops saying it is fictional.
      ...(sample ? { verified: false, example: true, example_reply: null } : {}),
    })
    .eq("id", link.household_id);
  if (householdError) throw householdError;
  // A sample's gallery is public, so the shape of it (how many pictures and videos, their kind and
  // their alt text) is kept here for the public reader to answer from. The media itself stays in
  // the sample's own account; this index is replaced on every read, so a picture the operator took
  // out of that record stops being offered with the same read that noticed it was gone.
  if (sample) {
    const { error } = await admin.rpc("set_odp_sample_media", {
      p_household_id: link.household_id,
      p_items: sampleMediaRows(p),
    });
    if (error) throw error;
  }
  const { data: people, error: peopleError } = await admin
    .from("people")
    .select("id")
    .eq("household_id", link.household_id);
  if (peopleError) throw peopleError;
  const { data: memberLinks, error: memberLinksError } = await admin
    .from("odp_member_links")
    .select("person_id,member_key")
    .eq("household_id", link.household_id);
  if (memberLinksError) throw memberLinksError;
  const keysByPerson = new Map(
    (memberLinks ?? []).map((item) => [item.person_id as string, item.member_key as string]),
  );
  for (const person of people ?? []) {
    const key = keysByPerson.get(person.id as string);
    const source = sourcePeople.find((item) => item["memberKey"] === key);
    if (!source) continue;
    const { error } = await admin
      .from("people")
      .update({
        ...personUpdate(source),
        ...(sample ? { verified: false } : {}),
      })
      .eq("id", person.id);
    if (error) throw error;
  }
  if (ownListing) {
    const { error } = await admin
      .from("listings")
      .update({
        ...listingFields(l),
        // One that is shown already is not written "on" again: it may have been hidden here meanwhile.
        ...(shown
          ? {
              ...(ownListing.status === "on" ? {} : { status: "on" }),
              last_confirmed_at: new Date().toISOString(),
            }
          : { status: "off" }),
      })
      .eq("id", ownListing.id);
    if (error) throw error;
  }
  const { error: linkError } = await admin
    .from("odp_profile_links")
    .update({ active: on, last_seen_at: new Date().toISOString(), ...cover })
    .eq("household_id", link.household_id)
    .eq("listing_uri", link.listing_uri);
  if (linkError) throw linkError;
}

async function syncLinks(
  admin: SupabaseClient,
  space: string,
  credential: string,
  keypair: P256Keypair,
): Promise<{ updated: number; failed: number }> {
  const authority = space.split("/")[1]!;
  const writers = new Set<string>();
  let cursor: string | undefined;
  do {
    const q = new URLSearchParams({ space, limit: "100", ...(cursor ? { cursor } : {}) });
    const { headers } = await createSpaceSigHeaders({
      authorization: `Atproto-Space-Credential ${credential}`,
      audience: authority as Parameters<typeof createSpaceSigHeaders>[0]["audience"],
      keypair,
    });
    const response = await homeFetch(
      `${sharedSpaceHome().pdsUrl}/xrpc/com.atproto.space.listWriters?${q}`,
      {
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!response.ok) throw new Error(`Space writer scan failed (${response.status})`);
    const page = await readJsonLimited<{ repos: { repo: string }[]; cursor?: string }>(response);
    page.repos.forEach((item) => writers.add(item.repo));
    if (writers.size > 10000) throw new Error("Space writer scan exceeds safe size");
    cursor = page.cursor;
  } while (cursor);
  const { data: links, error } = await admin
    .from("odp_profile_links")
    .select(LINK_FIELDS)
    .is("space_uri", null);
  if (error) throw error;
  let updated = 0;
  let failed = 0;
  for (const link of (links as Linked[]) ?? []) {
    try {
      if (!writers.has(link.did)) {
        await inactivateLink(admin, link);
      } else await projectLink(admin, link, space, credential, keypair);
      updated += 1;
    } catch (error) {
      console.error("Space projection failed for one linked DID", error);
      failed += 1;
    }
  }
  return { updated, failed };
}

async function syncChanges(
  admin: SupabaseClient,
  space: string,
  credential: string,
  keypair: P256Keypair,
  feedToken: string,
): Promise<{ updated: number; failed: number }> {
  const { data: lastCursor, error: cursorError } = await admin.rpc("odp_sync_cursor");
  if (cursorError) throw cursorError;
  let cursor = Number(lastCursor ?? 0);
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error("Invalid Space feed cursor");
  let updated = 0;
  let failed = 0;
  for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
    const q = new URLSearchParams({ after: String(cursor), limit: "100" });
    const response = await fetch(`${sharedSpaceHome().accounts}/v1/space/changes?${q}`, {
      headers: { authorization: `Bearer ${feedToken}` },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`Space change feed unavailable (${response.status})`);
    const page = await readJsonLimited<{
      spaceUri: string;
      cursor: number | string;
      events: { seq: number; did: string; removed: boolean }[];
    }>(response);
    if (page.spaceUri !== space) throw new Error("Space feed is for another Space");
    cursor = await projectFeedEvents(
      page.events,
      cursor,
      async (event) => {
        const { data: link, error: linkError } = await admin
          .from("odp_profile_links")
          .select(LINK_FIELDS)
          .eq("did", event.did)
          .is("space_uri", null)
          .maybeSingle();
        if (linkError) throw linkError;
        if (!link) return;
        if (event.removed) {
          await inactivateLink(admin, link as Linked);
        } else await projectLink(admin, link as Linked, space, credential, keypair);
        updated += 1;
      },
      async (next) => {
        const { error } = await admin.rpc("advance_odp_sync_cursor", { p_cursor: next });
        if (error) throw error;
      },
    );
    const reported = Number(page.cursor);
    if (!Number.isSafeInteger(reported) || reported < cursor) {
      throw new Error("Space feed returned an invalid cursor");
    }
    if (page.events.length < 100) return { updated, failed };
  }
  throw new Error("Space feed exceeds one refresh batch");
}

// The managed account uses this lease when it removes its native profile and wipes Browse.
// Take it before reading any source records and hold it through the last projection write.
export async function withOwnerProjectionLease<T>(
  admin: Pick<SupabaseClient, "rpc">,
  userId: string,
  managed: boolean,
  project: () => Promise<T>,
): Promise<T | null> {
  if (!managed) return await project();
  const claim = await admin.rpc("claim_odp_owner_migration", { p_user_id: userId });
  if (claim.error) throw claim.error;
  if (!claim.data) return null;
  try {
    return await project();
  } finally {
    const released = await admin.rpc("finish_odp_owner_migration", {
      p_user_id: userId,
      p_claimed: claim.data,
    });
    if (released.error)
      console.error("Could not release the owner profile projection claim", released.error);
  }
}

async function syncOwnerLinks(admin: SupabaseClient): Promise<{ updated: number; failed: number }> {
  const { data: links, error } = await admin
    .from("odp_profile_links")
    .select(`${LINK_FIELDS},author_user_id,active`)
    .is("source_home", null)
    .not("space_uri", "is", null)
    .order("owner_checked_at", { ascending: true, nullsFirst: true })
    .order("household_id", { ascending: true })
    .limit(16);
  if (error) throw error;
  let updated = 0;
  let failed = 0;
  for (const link of (links ?? []) as (AuthoredLink & { active: boolean })[]) {
    try {
      const mark = await admin
        .from("odp_profile_links")
        .update({ owner_checked_at: new Date().toISOString() })
        .eq("household_id", link.household_id)
        .eq("space_uri", link.space_uri!);
      if (mark.error) throw mark.error;
      // A link whose author deleted their account has no managed account to hold a lease for.
      const author = link.author_user_id;
      const managed = author
        ? await admin
            .from("odp_managed_accounts")
            .select("did")
            .eq("user_id", author)
            .eq("did", link.did)
            .maybeSingle()
        : { data: null, error: null };
      if (managed.error) throw managed.error;
      const projected = await withOwnerProjectionLease(
        admin,
        author ?? "",
        Boolean(author && managed.data),
        async () => {
          try {
            const host = await repoHost(link.did);
            const grant = await grantAtHome(
              link.did,
              host,
              await identityOf(admin, link.did, host),
            );
            await projectLink(admin, link, grant.space, grant.credential, grant.keypair);
          } catch (error) {
            // One that nobody sees already is not emptied: its owner was leaving and may have stayed.
            if (isUnavailable(error) && link.active) {
              await inactivateLink(admin, link);
            }
            throw error;
          }
          return true;
        },
      );
      if (projected) updated += 1;
    } catch (error) {
      console.error("Owner Space projection could not be refreshed", error);
      failed += 1;
    }
  }
  return { updated, failed };
}

export function isUnavailable(error: unknown): boolean {
  return (
    error instanceof ProfileHostMismatch ||
    (error instanceof SpaceRequestError &&
      ([401, 403, 404].includes(error.status) ||
        ["SpaceNotFound", "SpaceDeleted", "Forbidden", "AuthRequired", "AppNotAuthorized"].includes(
          error.code,
        )))
  );
}

function verifiedHomes(): ProfileHome[] {
  const homes = profileHomes(profileHomesSecret());
  const primaryToken = webhookToken();
  if (primaryToken && homes.some((home) => home.webhookToken === primaryToken))
    throw new Error("A peer home cannot use the primary webhook token");
  return homes;
}

export async function remoteProjection(
  owner: string,
  space: string,
  profiles: { rkey: string; value: Value }[],
  listings: { rkey: string; value: Value }[],
  allowExamples = false,
): Promise<Value | null> {
  const profile = profiles.find(({ rkey }) => rkey === "self")?.value;
  const kind = string(profile?.kind);
  const name = string(profile?.displayName).trim();
  if (
    profile?.$type !== PROFILE ||
    !["single", "couple", "group"].includes(kind) ||
    !name ||
    (profile.example === true && !allowExamples) ||
    !Array.isArray(profile.people) ||
    profile.people.length < 1 ||
    profile.people.length > 12
  )
    return null;
  const people = profile.people.map((p: Value | null, i: number) => {
    const name = capText(string(p?.name).trim(), LIMITS.name);
    const key = string(p?.memberKey) || `import-position-${i}`;
    if (!p || !name || key.length > 80) return null;
    return { name, memberKey: key, ...personFields(p) };
  });
  if (
    people.some((p) => p === null) ||
    new Set(people.map((p) => p?.memberKey)).size !== people.length
  )
    return null;
  const source = listings
    .filter(
      ({ rkey, value }) =>
        /^[a-z2-7]{13}$/.test(rkey) &&
        value?.$type === LISTING &&
        value.status === "on" &&
        validTiming(value.timing) &&
        (value.example !== true || allowExamples) &&
        matchesListingTarget(value.profile, `${space}/${owner}/${PROFILE}/self`) &&
        listingMeet(value).length,
    )
    .sort((a, b) => (a.rkey === b.rkey ? 0 : a.rkey < b.rkey ? 1 : -1))
    .find(({ value }) => {
      const t = value.timing as Value;
      return (
        t.kind === "open" || Date.parse(string(t.kind === "now" ? t.until : t.to)) > Date.now()
      );
    });
  if (!source) return null;
  const l = source.value;
  const example = profile.example === true || l.example === true;
  let coverRevision: string | null = null;
  let coverKind: string | null = null;
  try {
    const lead = pickOwnedBlob(profile, "image", 0);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(lead.blob.cid));
    coverRevision = [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    coverKind = lead.kind;
  } catch (error) {
    if (!(error instanceof MediaRefusal)) throw error;
  }
  return {
    listingKey: source.rkey,
    coverRevision,
    coverKind,
    people,
    household: {
      kind,
      display_name: capText(name, LIMITS.displayName),
      ...householdText(profile),
      example,
    },
    listing: listingFields(l),
  };
}

async function syncHome(
  admin: SupabaseClient,
  home: ProfileHome,
): Promise<{ updated: number; failed: number; backlog: boolean }> {
  const origin = { p_origin: home.accounts };
  const claim = await admin.rpc("claim_odp_home", origin);
  if (claim.error) throw claim.error;
  if (!claim.data) return { updated: 0, failed: 0, backlog: false };
  const args = { ...origin, p_run: claim.data.run };
  let updated = 0;
  let failed = 0;
  let backlog = false;
  const deadline = Date.now() + 80_000;
  try {
    let cursor = Number(claim.data.cursor);
    if (!Number.isSafeInteger(cursor) || cursor < 0)
      throw new Error("Invalid saved profile directory cursor");
    directory: for (let page = 0; page < 5; page++) {
      const events = await readDirectory(home, cursor);
      // Receipt and cursor advance in the same database transaction.
      for (const event of events) {
        if (Date.now() >= deadline) {
          backlog = true;
          break directory;
        }
        const { error } = await admin.rpc("note_odp_home_event", {
          ...args,
          p_seq: event.seq,
          p_profile_id: event.profileId,
          p_did: event.removed ? null : event.did,
        });
        if (error) throw error;
        cursor = event.seq;
      }
      if (events.length < 100) break;
      if (page === 4) backlog = true;
    }
    refresh: for (;;) {
      const targets = await admin.rpc("odp_home_refresh", args);
      if (targets.error) throw targets.error;
      const rows = targets.data as { profile_id: string; did: string }[];
      if (rows.length === 0) break;
      for (let batch = 0; batch < rows.length; batch += 8) {
        if (Date.now() >= deadline) {
          backlog = true;
          break refresh;
        }
        await Promise.all(
          rows.slice(batch, batch + 8).map(async (target) => {
            let projection: Value | null = null;
            let result: "read" | "unavailable" | "retry";
            try {
              const host = checkedProfileHost(home, await repoHost(target.did));
              const grant = await grantAtHome(target.did, host, home.identity);
              const read = (collection: string) =>
                requireAtRecord(
                  target.did,
                  collection,
                  grant.space,
                  grant.credential,
                  grant.keypair,
                  host,
                );
              const [profiles, listings] = await Promise.all([read(PROFILE), read(LISTING)]);
              projection = await remoteProjection(
                target.did,
                grant.space,
                profiles,
                listings,
                home.allowExamples,
              );
              result = projection ? "read" : "unavailable";
            } catch (error) {
              result = isUnavailable(error) ? "unavailable" : "retry";
            }
            const targetArgs = { ...args, p_profile_id: target.profile_id, p_did: target.did };
            const { error } = await admin.rpc("project_odp_home_profile", {
              ...targetArgs,
              p_result: result,
              p_projection: projection,
            });
            if (error || result === "retry") failed += 1;
            else updated += 1;
            if (error) {
              console.error("Could not store Open Dating profile projection", error);
              const retry = await admin.rpc("project_odp_home_profile", {
                ...targetArgs,
                p_result: "retry",
              });
              if (retry.error) throw retry.error;
            }
          }),
        );
      }
    }
    return { updated, failed, backlog };
  } finally {
    const release = await admin.rpc("finish_odp_home", args);
    if (release.error)
      console.error("Could not release the Open Dating home sync lease", release.error);
  }
}

/** How long the scheduled run waits for a member rescan to finish: it asks every two seconds, 45 seconds at most. */
export const scheduledWait = { pollMs: 2_000, maxMs: 45_000 };

/**
 * The scheduled run's single-runner lease (five-minute webhook), and its one-minute pause after a
 * run. It never runs at the same time as a member rescan: when one is running, the database marks
 * the scheduled run as waiting, which keeps new rescans from starting (migration 0082), and the
 * run asks again until that rescan is done, so rescans can delay it a little but never starve it.
 */
export async function withSyncLease(
  admin: Pick<SupabaseClient, "rpc">,
  run: () => Promise<{ updated: number; failed: number }>,
): Promise<{ updated: number; failed: number; skipped?: boolean }> {
  const giveUp = Date.now() + scheduledWait.maxMs;
  let runId: string;
  for (;;) {
    const { data, error: claimError } = await admin.rpc("claim_scheduled_odp_sync");
    if (claimError) throw claimError;
    const claim = data as { run_id?: unknown; wait?: unknown } | null;
    if (typeof claim?.run_id === "string") {
      runId = claim.run_id;
      break;
    }
    // another scheduled run holds the lease, or the pause has not passed: nothing to wait for
    if (claim?.wait !== true || Date.now() + scheduledWait.pollMs > giveUp)
      return { updated: 0, failed: 0, skipped: true };
    await new Promise((resolve) => setTimeout(resolve, scheduledWait.pollMs));
  }
  let success = false;
  try {
    const result = await run();
    success = true;
    return result;
  } finally {
    const { error } = await admin.rpc("finish_odp_sync", { p_run_id: runId, p_success: success });
    if (error) console.error("Could not release Space sync lease", error);
  }
}

/**
 * A member's rescan of the shared Space has a lease of its own (migration 0082): one rescan at a
 * time for all members, none while the scheduled run holds its lease or waits for a rescan to
 * finish, and a rescan never sets the scheduled run's one-minute pause, so frequent rescans never
 * make it skip.
 */
async function withMemberSyncLease(
  admin: SupabaseClient,
  run: () => Promise<{ updated: number; failed: number }>,
): Promise<{ updated: number; failed: number; skipped?: boolean }> {
  const { data: runId, error: claimError } = await admin.rpc("claim_member_odp_lease");
  if (claimError) throw claimError;
  if (!runId) return { updated: 0, failed: 0, skipped: true };
  try {
    return await run();
  } finally {
    const { error } = await admin.rpc("finish_member_odp_lease", { p_run_id: runId });
    if (error) console.error("Could not release the member rescan lease", error);
  }
}

function adminClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const secrets = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}") as Record<
    string,
    string
  >;
  const adminKey = secrets.default ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !adminKey) throw new Error("Supabase function keys are unavailable");
  return createClient(url, adminKey, { auth: { persistSession: false } });
}

type Grant = { space: string; credential: string; keypair: P256Keypair };
// The server's own read credential, held in memory for a few minutes so one page of sample cards
// does not ask the authority ten times for the same grant. It is an authorization, not content: no
// picture and no video is kept here, or anywhere else on this server.
let heldGrant: { grant: Grant; until: number } | null = null;
// Where each sample's AT account lives, once its DID document has been read and checked. An
// identity lookup, again not content, and it is checked again before every byte travels.
const sampleHosts = new Map<string, { origin: string; until: number }>();

async function serverGrant(): Promise<Grant> {
  if (heldGrant && heldGrant.until > Date.now()) return heldGrant.grant;
  const feedToken = feedTokenSecret();
  if (!feedToken) throw new Error("Space credential secrets unavailable");
  const keypair = await P256Keypair.create();
  const response = await fetch(`${sharedSpaceHome().accounts}/v1/space/credential`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: { authorization: `Bearer ${feedToken}`, "content-type": "application/json" },
    body: JSON.stringify({ credentialKey: keypair.did() }),
  });
  if (!response.ok) throw new Error(`Space credential unavailable (${response.status})`);
  const granted = await readJsonLimited<{ credential: string; spaceUri: string }>(response);
  if (granted.spaceUri !== spaceUri()) throw new Error("Space credential is for another Space");
  const grant: Grant = { space: granted.spaceUri, credential: granted.credential, keypair };
  heldGrant = { grant, until: Date.now() + 4 * 60_000 };
  return grant;
}

async function sampleRepoHost(did: string): Promise<string> {
  const held = sampleHosts.get(did);
  if (held && held.until > Date.now()) return held.origin;
  const origin = await repoHost(did);
  sampleHosts.set(did, { origin, until: Date.now() + 10 * 60_000 });
  return origin;
}

/** The allowlist, read fresh: which AT account, if any, this ordinal may be read from. */
async function sampleGate(
  admin: SupabaseClient,
  ordinal: number,
): Promise<{ did: string; householdId: string }> {
  const { data: source, error } = await admin
    .from("odp_sample_sources")
    .select("ordinal,household_id,did")
    .eq("ordinal", ordinal)
    .maybeSingle();
  if (error) throw error;
  if (!source) throw new MediaRefusal(404, NOT_A_SAMPLE);
  const { data: link, error: linkError } = await admin
    .from("odp_profile_links")
    .select("did,active")
    .eq("household_id", source.household_id as string)
    .maybeSingle();
  if (linkError) throw linkError;
  const { data: household, error: householdError } = await admin
    .from("households")
    .select("example")
    .eq("id", source.household_id as string)
    .maybeSingle();
  if (householdError) throw householdError;
  return allowSampleRead(
    ordinal,
    source as SampleRow,
    link as LinkRow | null,
    household as HouseholdRow | null,
  );
}

/** Opens one declared blob at its AT host without storing a copy. */
async function openProfileBlob(
  did: string,
  blob: DeclaredBlob,
  grant: Grant,
  host: string,
): Promise<ProfileBlob> {
  const { headers } = await createSpaceSigHeaders({
    authorization: `Atproto-Space-Credential ${grant.credential}`,
    audience: did as Parameters<typeof createSpaceSigHeaders>[0]["audience"],
    keypair: grant.keypair,
  });
  const base = safeRemoteBase(host);
  const q = new URLSearchParams({ space: grant.space, repo: did, cid: blob.cid });
  return fetchProfileBlob(
    new URL(`${base.origin}/xrpc/com.atproto.space.getBlob?${q}`),
    blob,
    headers,
    configuredProtocolHost(base.origin),
  );
}

async function respondToProfileBlob(
  did: string,
  blob: DeclaredBlob,
  grant: Grant,
  host: string,
  headers: Record<string, string>,
): Promise<Response | null> {
  try {
    const body = await openProfileBlob(did, blob, grant, host);
    return body instanceof Uint8Array
      ? checkedBlobResponse(body, headers)
      : await verifiedResponse(body, blob.size, blob.cid, headers);
  } catch (error) {
    if (error instanceof BlobMismatch) return null;
    throw error;
  }
}

type BindInput = {
  delegationToken?: unknown;
  operation?: unknown;
  ownerMemberKey?: unknown;
  householdId?: unknown;
  kind?: unknown;
  index?: unknown;
  cid?: unknown;
};

/** The profile record a visible owner Space link points at, read with the server's own grant. */
async function readOwnedRecord(link: { did: string; source_home?: string | null }) {
  const home = link.source_home
    ? verifiedHomes().find((item) => item.accounts === link.source_home)
    : undefined;
  if (link.source_home && !home) return null;
  const resolved = await repoHost(link.did);
  const host = home ? checkedProfileHost(home, resolved) : resolved;
  const grant = await grantAtHome(
    link.did,
    host,
    home?.identity ?? (await identityOf(adminClient(), link.did, host)),
  );
  const records = await requireAtRecord(
    link.did,
    PROFILE,
    grant.space,
    grant.credential,
    grant.keypair,
    host,
  );
  const profile = records.find((item) => item.rkey === "self")?.value;
  if (!profile || profile.$type !== PROFILE) return null;
  return { profile, grant, host };
}

async function ownedMedia(userClient: SupabaseClient, input: BindInput): Promise<Response> {
  const noMedia = () => answer(404, { error: "Profile media could not be found" });
  if (typeof input.householdId !== "string" || !/^hh_[A-Za-z0-9_-]{1,80}$/.test(input.householdId))
    return noMedia();
  const isManifest = input.kind === undefined && input.index === undefined;
  const kind = input.kind;
  const index = input.index;
  if (
    !isManifest &&
    ((kind !== "image" && kind !== "video" && kind !== "poster") ||
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= (kind === "image" ? MAX_IMAGES : MAX_VIDEOS))
  )
    return noMedia();
  const { data: linked, error } = await userClient.rpc("my_visible_odp_owner_media", {
    p_household_id: input.householdId,
  });
  if (error) throw error;
  if (!linked || typeof linked.did !== "string" || linked.space_uri !== ownerSpaceUri(linked.did))
    return noMedia();
  try {
    const record = await readOwnedRecord(linked);
    if (!record) return noMedia();
    const { profile, grant, host } = record;
    const owner = linked.is_owner === true;
    // Videos are asked about themselves, never through their posters (pictures.ts).
    const gates = await gatePictures(adminClient(), input.householdId, mediaItems(profile), {
      owner,
    });
    if (isManifest) {
      let name = "";
      if (!owner) {
        const { data: shown } = await adminClient()
          .from("households")
          .select("display_name")
          .eq("id", input.householdId)
          .maybeSingle();
        if (typeof shown?.display_name === "string") name = shown.display_name;
      }
      return new Response(JSON.stringify(pictureManifest(profile, gates, owner, name)), {
        status: 200,
        headers: { ...cors, "cache-control": "private, no-store" },
      });
    }
    if (!mayServe(profile, gates, kind as "image" | "video" | "poster", index as number, owner))
      return noMedia();
    const blob = pickOwnedBlob(profile, kind as "image" | "video" | "poster", index as number).blob;
    // Only an address that names its bytes, and only those bytes, checked whole before a viewer
    // gets any of them (blob-hash.ts): what the check passed is what others see.
    if (!memberAddress(blob.cid)) return noMedia();
    const response = await respondToProfileBlob(
      linked.did,
      blob,
      grant,
      host,
      {
        ...cors,
        "content-type": blob.mime,
        "cache-control": "private, no-store",
        "content-disposition": "inline",
        "x-content-type-options": "nosniff",
      },
    );
    if (response) return response;
    console.error("A member's AT host sent other bytes than its record names", input.householdId);
    return noMedia();
  } catch (error) {
    if (error instanceof MediaRefusal || (error instanceof SpaceRequestError && error.status < 500))
      return noMedia();
    throw error;
  }
}

/**
 * One queued picture's or video's bytes for the picture check, which runs as the service role and
 * names nothing but a household, a cid and, for a video, the kind "video". Only a blob the profile's
 * own record names in an image or poster slot (or, asked as a video, in a video slot) is returned,
 * and never a fictional sample's.
 */
async function queuedMedia(
  admin: SupabaseClient,
  householdId: unknown,
  cid: unknown,
  kind: unknown,
): Promise<Response> {
  const noMedia = () => answer(404, { error: "Profile media could not be found" });
  if (
    typeof householdId !== "string" ||
    !/^hh_[A-Za-z0-9_-]{1,80}$/.test(householdId) ||
    typeof cid !== "string" ||
    (kind !== undefined && kind !== "video")
  )
    return noMedia();
  const { data: link, error } = await admin
    .from("odp_profile_links")
    .select("did,space_uri,source_home,households!inner(example)")
    .eq("household_id", householdId)
    .eq("active", true)
    .eq("households.example", false)
    .maybeSingle();
  if (error) throw error;
  if (!link || typeof link.did !== "string" || link.space_uri !== ownerSpaceUri(link.did))
    return noMedia();
  try {
    const record = await readOwnedRecord(link as { did: string; source_home: string | null });
    if (!record) return noMedia();
    const named =
      kind === "video" ? namedVideo(record.profile, cid) : namedPicture(record.profile, cid);
    if (!named) return noMedia();
    const blob = pickOwnedBlob(record.profile, named.kind, named.position).blob;
    // the whole blob (at most 16 MB, the record's limit) is checked against its address before the
    // check gets a byte of it; other bytes are no media, and the check records an error (blob-hash.ts)
    if (!memberAddress(blob.cid)) return noMedia();
    const response = await respondToProfileBlob(
      link.did,
      blob,
      record.grant,
      record.host,
      {
        ...cors,
        "content-type": blob.mime,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    );
    if (response) return response;
    console.error("A member's AT host sent other bytes than its record names", householdId);
    return noMedia();
  } catch (error) {
    if (error instanceof MediaRefusal || (error instanceof SpaceRequestError && error.status < 500))
      return noMedia();
    throw error;
  }
}

/**
 * Who may link a profile to a Space, or refresh that link: whoever linked it. Before it is linked,
 * and once the one who linked it has deleted their account (the link's author is then null), the
 * profile's first person: `first` is the lowest position among its joined people, because positions
 * are not renumbered when someone leaves, so after the first person leaves nobody is at position 0.
 * A partner who joined later never takes a profile over while the one who linked it is still here.
 */
export function ownsProfileLink(
  link: { author_user_id?: string | null } | null | undefined,
  userId: string,
  position: number,
  first: number | null = 0,
): boolean {
  if (link?.author_user_id) return link.author_user_id === userId;
  return first !== null && position === first;
}

/** The position of the household's first joined person now (see ownsProfileLink), or null. */
export async function firstPosition(
  admin: Pick<SupabaseClient, "from">,
  householdId: string,
): Promise<number | null> {
  const { data, error } = await admin
    .from("people")
    .select("position")
    .eq("household_id", householdId)
    .eq("joined", true)
    .order("position", { ascending: true })
    .limit(1);
  if (error) throw error;
  const position = (data as { position?: unknown }[] | null)?.[0]?.position;
  return typeof position === "number" ? position : null;
}

/** ownsProfileLink, asking for the first person only when the link has no author. */
async function mayOwnProfileLink(
  admin: SupabaseClient,
  link: { author_user_id?: string | null } | null | undefined,
  householdId: string,
  userId: string,
  position: number,
): Promise<boolean> {
  if (link?.author_user_id) return ownsProfileLink(link, userId, position);
  return ownsProfileLink(link, userId, position, await firstPosition(admin, householdId));
}
const NOT_OWNER = "Only the profile owner can connect this Space";

async function bindOwnedProfile(
  admin: SupabaseClient,
  input: BindInput,
  session: { householdId: string; userId: string; personId: string; position: number },
): Promise<Response> {
  const { householdId, userId, personId } = session;
  const [managedResult, connectedResult, linkResult] = await Promise.all([
    admin.from("odp_managed_accounts").select("did").eq("user_id", userId).maybeSingle(),
    admin.from("odp_connected_accounts").select("did").eq("user_id", userId).maybeSingle(),
    admin
      .from("odp_profile_links")
      .select(`${LINK_FIELDS},author_user_id`)
      .eq("household_id", householdId)
      .maybeSingle(),
  ]);
  if (managedResult.error) throw managedResult.error;
  if (connectedResult.error) throw connectedResult.error;
  if (linkResult.error) throw linkResult.error;
  if (!(await mayOwnProfileLink(admin, linkResult.data, householdId, userId, session.position)))
    return answer(403, { error: NOT_OWNER });
  const connected = (connectedResult.data?.did as string | undefined) ?? null;
  let did: string | null = connected ?? (managedResult.data?.did as string | null) ?? null;
  if (input.operation === "refreshOwner" && linkResult.data?.space_uri)
    did = linkResult.data.did as string;
  const legacySpace = spaceUri();
  let oldGrant: { credential: string; keypair: P256Keypair } | null = null;
  if (!did) {
    const proof = input.delegationToken;
    if (typeof proof !== "string" || !proof || proof.length > 8192)
      return answer(400, { error: "AT delegation token required" });
    const proven = delegationIssuer(proof, legacySpace);
    if (did && did !== proven) return answer(403, { error: "AT account could not be verified" });
    did = proven;
    oldGrant = await memberSpaceGrant(legacySpace, proof);
    if (!oldGrant) return answer(403, { error: "AT account could not be verified" });
  }
  if (linkResult.data && linkResult.data.did !== did)
    return answer(409, { error: "This profile is already linked to another AT account" });

  const ownerDid = did;
  const existing = linkResult.data as AuthoredLink | null;
  const result = await withOwnerProjectionLease(
    admin,
    userId,
    Boolean(managedResult.data?.did),
    () => bindOwnedSource(admin, input, session, ownerDid, existing, oldGrant, Boolean(connected)),
  );
  return result ?? answer(409, { error: "Your profile is updating. Try again in a moment." });
}

async function bindOwnedSource(
  admin: SupabaseClient,
  input: BindInput,
  { householdId, userId, personId }: { householdId: string; userId: string; personId: string },
  did: string,
  existing: AuthoredLink | null,
  oldGrant: { credential: string; keypair: P256Keypair } | null,
  connected: boolean,
): Promise<Response> {
  const host = await repoHost(did);
  const grant = await grantAtHome(did, host, await identityOf(admin, did, host));
  if (input.operation === "refreshOwner") {
    if (!existing?.space_uri)
      return answer(409, { error: "Link your own Space before refreshing this profile" });
    await projectLink(admin, existing, grant.space, grant.credential, grant.keypair);
    const { data: row, error } = await admin
      .from("odp_profile_links")
      .select("active")
      .eq("household_id", householdId)
      .single();
    if (error) throw error;
    return answer(200, { ok: true, active: row.active });
  }
  if (existing && !existing.space_uri) {
    if (!oldGrant)
      return answer(409, { error: "Finish moving the profile to its own Space first" });
    const records = await requireAtRecord(
      did,
      PROFILE,
      spaceUri(),
      oldGrant.credential,
      oldGrant.keypair,
      host,
    );
    if (records.some((item) => item.rkey === "self"))
      return answer(409, {
        error: "The earlier shared profile must be removed before linking this one",
      });
  }
  const [profiles, listings, mapping] = await Promise.all([
    requireAtRecord(did, PROFILE, grant.space, grant.credential, grant.keypair, host),
    requireAtRecord(did, LISTING, grant.space, grant.credential, grant.keypair, host),
    admin.from("odp_member_links").select("member_key").eq("person_id", personId).maybeSingle(),
  ]);
  if (mapping.error) throw mapping.error;
  const profileUri = `${grant.space}/${did}/${PROFILE}/self`;
  const profile = profiles.find(
    ({ rkey, value }) => rkey === "self" && value.$type === PROFILE,
  )?.value;
  const listing = ownListing(
    listings.filter(
      ({ rkey, value }) =>
        /^[234567abcdefghijklmnopqrstuvwxyz]{13}$/.test(rkey) &&
        value.$type === LISTING &&
        matchesListingTarget(value.profile, profileUri),
    ),
    `${grant.space}/${did}/${LISTING}`,
    existing?.listing_uri,
  );
  if (!profile || !listing || !validRoster(profile.people))
    return answer(409, { error: "Save the profile and listing to your own Space first" });
  const selectedKey =
    typeof input.ownerMemberKey === "string" ? input.ownerMemberKey : mapping.data?.member_key;
  if (
    !selectedKey ||
    ownerMemberIndex(profile.people, selectedKey) < 0 ||
    (mapping.data?.member_key && mapping.data.member_key !== selectedKey)
  )
    return answer(409, { error: "Choose which profile member is you before linking" });
  const linked = {
    household_id: householdId,
    did,
    profile_uri: profileUri,
    listing_uri: `${grant.space}/${did}/${LISTING}/${listing.rkey}`,
    author_user_id: userId,
    space_uri: grant.space,
    active: false,
    last_seen_at: new Date().toISOString(),
  };
  if (!(await reconcileMembers(admin, householdId, profile.people, { personId, key: selectedKey })))
    return answer(409, { error: "A signed-in member is missing from the profile" });
  if (connected) {
    // The database checks once more, at the moment of linking, whose account this is.
    const result = await admin.rpc("link_odp_connected_profile", {
      p_user_id: userId,
      p_household_id: householdId,
      p_did: did,
      p_listing_uri: linked.listing_uri,
    });
    if (result.error) throw result.error;
    const refused = refusedConnection(result.data);
    if (refused) return answer(409, refused);
  } else {
    const result = await admin
      .from("odp_profile_links")
      .upsert(linked, { onConflict: "household_id" });
    if (result.error) throw result.error;
  }
  const mapped = await admin
    .from("odp_member_links")
    .upsert(
      { person_id: personId, household_id: householdId, member_key: selectedKey },
      { onConflict: "person_id" },
    );
  if (mapped.error) throw mapped.error;
  await projectLink(admin, linked, grant.space, grant.credential, grant.keypair);
  return answer(200, { ok: true, did, spaceUri: grant.space });
}

/**
 * Only a byte range needs the whole blob in hand, and only up to what the record declares, checked
 * against its address where that names its bytes (blob-hash.ts).
 */
async function readSampleBytes(
  body: ReadableStream<Uint8Array>,
  size: number,
  cid: string,
): Promise<Uint8Array<ArrayBuffer>> {
  try {
    return await verifiedBytes(body, size, cid);
  } catch (error) {
    if (error instanceof BlobMismatch) throw new MediaRefusal(404, NOT_A_SAMPLE);
    throw error;
  }
}

// A fictional sample's gallery is public on purpose, so any page may read it. There is nothing
// private behind this door and nothing to send with a request: no cookie, no key, no account.
const mediaCors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
  "access-control-allow-headers": "accept, range",
};
const mediaJson = { ...mediaCors, "content-type": "application/json", "cache-control": "no-store" };

/** What each live sample's gallery holds: counts, kinds and alt text, never a byte. */
async function sampleManifest(admin: SupabaseClient): Promise<Response> {
  const { data: sources, error } = await admin
    .from("odp_sample_sources")
    .select("ordinal,household_id,did");
  if (error) throw error;
  const rows = (sources ?? []) as SampleRow[];
  const ids = rows.map((row) => row.household_id);
  let links = new Map<string, LinkRow>();
  let households = new Map<string, HouseholdRow>();
  const media = new Map<string, MediaRow[]>();
  if (ids.length) {
    const [linked, profiles, items] = await Promise.all([
      admin.from("odp_profile_links").select("household_id,did,active").in("household_id", ids),
      admin.from("households").select("id,example").in("id", ids),
      admin
        .from("odp_sample_media")
        .select("household_id,kind,position,picture_kind,alt,duration_ms")
        .in("household_id", ids),
    ]);
    if (linked.error) throw linked.error;
    if (profiles.error) throw profiles.error;
    if (items.error) throw items.error;
    links = new Map(
      (linked.data ?? []).map((row) => [
        row.household_id as string,
        { did: row.did as string, active: Boolean(row.active) },
      ]),
    );
    households = new Map(
      (profiles.data ?? []).map((row) => [row.id as string, { example: Boolean(row.example) }]),
    );
    for (const row of items.data ?? []) {
      const list = media.get(row.household_id as string) ?? [];
      list.push(row as MediaRow);
      media.set(row.household_id as string, list);
    }
    for (const list of media.values()) list.sort((a, b) => a.position - b.position);
  }
  return new Response(JSON.stringify(buildManifest(rows, links, households, media)), {
    headers: mediaJson,
  });
}

/** One picture, video or video poster of one allowlisted sample, read through on every request. */
async function serveSampleMedia(
  request: Request,
  target: MediaTarget,
  admin: SupabaseClient,
  held = true,
): Promise<Response> {
  const allowed = await sampleGate(admin, target.ordinal);
  if (!held) heldGrant = null;
  const grant = await serverGrant();
  let picked: ReturnType<typeof pickSampleBlob>;
  let blob: ProfileBlob;
  try {
    const host = await sampleRepoHost(allowed.did);
    const records = await requireAtRecord(
      allowed.did,
      PROFILE,
      grant.space,
      grant.credential,
      grant.keypair,
      host,
    );
    const profile = records.find((item) => item.rkey === "self")?.value;
    if (!profile) throw new MediaRefusal(404, NOT_A_SAMPLE);
    picked = pickSampleBlob(profile, target.kind, target.index);
    blob = await openProfileBlob(allowed.did, picked.blob, grant, host);
  } catch (error) {
    if (error instanceof BlobMismatch) throw new MediaRefusal(404, NOT_A_SAMPLE);
    // A grant held from an earlier view may have been retired in the meantime. That is not a
    // sample without a picture, so it is read once more with a new one before anyone is told no.
    if (held && !(error instanceof MediaRefusal))
      return await serveSampleMedia(request, target, admin, false);
    throw error;
  }
  const size = picked.blob.size;
  const headers: Record<string, string> = {
    "content-type": picked.blob.mime,
    // Cherishly keeps no copy of a sample's media, and neither may anything between here and the
    // screen: every view is answered by reading that sample's own record again.
    "cache-control": "no-store",
    "content-disposition": "inline",
    "x-content-type-options": "nosniff",
    "accept-ranges": "bytes",
  };
  let span: { start: number; end: number } | null;
  try {
    span = readRange(request.headers.get("range"), size);
  } catch (error) {
    if (!(blob instanceof Uint8Array)) await blob.cancel();
    throw error;
  }
  if (request.method === "HEAD") {
    if (!(blob instanceof Uint8Array)) await blob.cancel();
    headers["content-length"] = String(span ? span.end - span.start + 1 : size);
    if (span) headers["content-range"] = `bytes ${span.start}-${span.end}/${size}`;
    return new Response(null, { status: span ? 206 : 200, headers });
  }
  // The usual view from a configured home streams. A range needs the bounded, checked bytes;
  // a blob from an external home has been checked already.
  if (!span) {
    headers["content-length"] = String(size);
    const body = blob instanceof Uint8Array ? blob : exactly(blob, size, picked.blob.cid);
    return new Response(body, { status: 200, headers });
  }
  const checked = blob instanceof Uint8Array ? blob : await readSampleBytes(blob, size, picked.blob.cid);
  const bytes = checked.subarray(span.start, span.end + 1);
  headers["content-length"] = String(bytes.length);
  headers["content-range"] = `bytes ${span.start}-${span.end}/${size}`;
  return new Response(bytes, { status: 206, headers });
}

/** Answers the browser from the origin it asked from when that origin is the app's own; the public reader's `*` stays. */
export async function handle(request: Request): Promise<Response> {
  const response = await handleRequest(request);
  const origin = acceptedOrigin(request.headers.get("origin"));
  if (origin && response.headers.get("access-control-allow-origin") === ODP_BIND_ORIGIN) {
    const headers = new Headers(response.headers);
    headers.set("access-control-allow-origin", origin);
    headers.append("vary", "origin");
    return new Response(response.body, { status: response.status, headers });
  }
  return response;
}

async function handleRequest(request: Request): Promise<Response> {
  // A fictional sample's pictures and video are read by anyone, because nobody is behind one and a
  // first visitor has no AT account to read them with. sample-media.ts holds the whole gate.
  if (request.method === "OPTIONS" && readMediaPath(new URL(request.url).pathname))
    return new Response(null, { status: 204, headers: mediaCors });
  if (request.method === "GET" || request.method === "HEAD") {
    const path = readMediaPath(new URL(request.url).pathname);
    if (!path) return answer(404, { error: "Not found" });
    try {
      const admin = adminClient();
      return "manifest" in path
        ? await sampleManifest(admin)
        : await serveSampleMedia(request, path, admin);
    } catch (error) {
      if (error instanceof MediaRefusal)
        return new Response(JSON.stringify({ error: error.message }), {
          status: error.status,
          headers: mediaJson,
        });
      console.error("A fictional sample's media could not be read", error);
      return new Response(
        JSON.stringify({ error: "That sample's pictures are unavailable right now" }),
        { status: 503, headers: mediaJson },
      );
    }
  }
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return answer(405, { error: "Method not allowed" });
  const body = await readJsonObject(request);
  if ("error" in body) return answer(body.status, { error: body.error });
  const input: BindInput = body.value;
  if (input.operation === "scheduled" || input.operation === "sampleBootstrap") {
    const token = webhookToken();
    const supplied = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    if (!supplied) return answer(401, { error: "Unauthorized" });
    try {
      // Keys are compared in constant time, and an unset one never matches (same-secret.ts).
      const primary = await sameSecret(supplied, token);
      const homes = input.operation === "scheduled" ? verifiedHomes() : [];
      let peer: (typeof homes)[number] | undefined;
      for (const home of homes)
        if (!primary && !peer && (await sameSecret(supplied, home.webhookToken))) peer = home;
      if (!primary && !peer) return answer(401, { error: "Unauthorized" });
      const url = Deno.env.get("SUPABASE_URL");
      const secrets = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}") as Record<
        string,
        string
      >;
      const adminKey = secrets.default ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      const feedToken = feedTokenSecret();
      if (!url || !adminKey) throw new Error("Space sync secrets unavailable");
      const admin = createClient(url, adminKey, { auth: { persistSession: false } });
      if (peer) {
        const { updated, failed, backlog } = await syncHome(admin, peer);
        return answer(200, {
          ok: true,
          updated,
          failed,
          homesBehind: backlog ? [peer.accounts] : [],
        });
      }
      const legacyFeed = async () => {
        if (!feedToken) throw new Error("Primary Space feed credentials are unavailable");
        const keypair = await P256Keypair.create();
        const grantResponse = await fetch(`${sharedSpaceHome().accounts}/v1/space/credential`, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(8000),
          headers: { authorization: `Bearer ${feedToken}`, "content-type": "application/json" },
          body: JSON.stringify({ credentialKey: keypair.did() }),
        });
        if (!grantResponse.ok)
          throw new Error(`Space credential unavailable (${grantResponse.status})`);
        const grant = await readJsonLimited<{ credential: string; spaceUri: string }>(
          grantResponse,
        );
        if (grant.spaceUri !== spaceUri()) throw new Error("Space credential is for another Space");
        if (input.operation === "sampleBootstrap")
          return syncLinks(admin, grant.spaceUri, grant.credential, keypair);
        return await syncChanges(admin, grant.spaceUri, grant.credential, keypair, feedToken);
      };
      // One lease for the primary run, as before. Inside it the public feed and the refresh of
      // members' own profiles run one after the other and fail on their own: a feed or a home that
      // is down never stops another home's members from refreshing.
      const syncPrimary = () =>
        withSyncLease(admin, async () => {
          if (input.operation === "sampleBootstrap") return await legacyFeed();
          const parts: { updated: number; failed: number }[] = [];
          let broken: unknown[] = [];
          for (const part of [legacyFeed, () => syncOwnerLinks(admin)]) {
            try {
              parts.push(await part());
            } catch (error) {
              broken = [...broken, error];
              console.error("Part of the primary refresh failed", error);
            }
          }
          if (broken.length === 2) throw broken[0];
          return {
            updated: parts.reduce((n, r) => n + r.updated, 0),
            failed: parts.reduce((n, r) => n + r.failed, 0) + broken.length,
          };
        });
      if (input.operation === "sampleBootstrap")
        return answer(200, { ok: true, ...(await syncPrimary()) });
      if (homes.length === 0) return answer(200, { ok: true, ...(await syncPrimary()) });
      const runs = await Promise.allSettled([
        syncPrimary(),
        ...homes.map((home) => syncHome(admin, home)),
      ]);
      let updated = 0;
      let failed = 0;
      const homesBehind: string[] = [];
      for (const [index, run] of runs.entries()) {
        if (run.status === "rejected") {
          failed += 1;
          console.error("An Open Dating home could not be synchronized", run.reason);
        } else {
          updated += run.value.updated;
          failed += run.value.failed;
          if ("backlog" in run.value && run.value.backlog)
            homesBehind.push(homes[index - 1]!.accounts);
        }
      }
      if (runs.every((run) => run.status === "rejected"))
        throw new Error("No Open Dating home could be synchronized");
      return answer(200, { ok: true, updated, failed, homesBehind });
    } catch (error) {
      console.error(error);
      return answer(503, { error: "Space index refresh failed" });
    }
  }
  if (input.operation === "queuedMedia") {
    const url = Deno.env.get("SUPABASE_URL");
    const secrets = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}") as Record<
      string,
      string
    >;
    const adminKey = secrets.default ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const supplied = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    // Only the service role: a missing Authorization header, or a key that is not set, never passes.
    if (
      !url ||
      !adminKey ||
      !supplied ||
      !(await oneOfSecrets(supplied, [adminKey, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")]))
    )
      return answer(401, { error: "Unauthorized" });
    try {
      return await queuedMedia(
        createClient(url, adminKey, { auth: { persistSession: false } }),
        input.householdId,
        input.cid,
        input.kind,
      );
    } catch (error) {
      console.error(error);
      return answer(503, { error: "Profile media is unavailable right now" });
    }
  }
  if (!acceptedOrigin(request.headers.get("origin"))) return answer(403, { error: "Wrong origin" });
  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!bearer) return answer(401, { error: `Sign in to ${appName()} first` });
  try {
    const url = Deno.env.get("SUPABASE_URL");
    const publishable = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}") as Record<
      string,
      string
    >;
    const secret = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}") as Record<
      string,
      string
    >;
    const publicKey = publishable.default ?? Deno.env.get("SUPABASE_ANON_KEY");
    const adminKey = secret.default ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !publicKey || !adminKey) throw new Error("Supabase function keys are unavailable");
    const auth = createClient(url, publicKey, { auth: { persistSession: false } });
    const admin = createClient(url, adminKey, { auth: { persistSession: false } });
    const { data: userData, error: authError } = await auth.auth.getUser(bearer);
    if (authError || !userData.user?.email_confirmed_at)
      return answer(401, { error: `You are signed out of ${appName()}. Sign in again.` });
    const { data: account, error: accountError } = await admin
      .from("accounts")
      .select("person_id, age, adult_confirmed_at, consent_at")
      .eq("user_id", userData.user.id)
      .single();
    if (
      accountError ||
      !account ||
      account.age < 18 ||
      !account.adult_confirmed_at ||
      !account.consent_at
    )
      return answer(403, { error: `You need an adult account on ${appName()}` });
    if (input.operation === "ownerMedia") {
      const viewer = createClient(url, publicKey, {
        auth: { persistSession: false },
        global: { headers: { Authorization: `Bearer ${bearer}` } },
      });
      return await ownedMedia(viewer, input);
    }
    if (input.operation === "accountHomes")
      return answer(200, { ok: true, homes: accountHomes(homeConfig()) });
    if (input.operation === "connectAccount") {
      const { status, body } = await connectAccount(
        admin,
        userData.user.id,
        input.delegationToken,
        homeConfig(),
        didDocument,
        repoHost,
      );
      return answer(status, body);
    }
    const { data: person, error: personError } = await admin
      .from("people")
      .select("household_id,position")
      .eq("id", account.person_id)
      .single();
    if (personError || !person?.household_id)
      return answer(409, { error: `Create a profile on ${appName()} first` });
    if (input.operation === "bindOwner" || input.operation === "refreshOwner") {
      return await bindOwnedProfile(admin, input, {
        householdId: person.household_id as string,
        userId: userData.user.id,
        personId: account.person_id as string,
        position: person.position as number,
      });
    }

    if (typeof input.delegationToken !== "string" || input.delegationToken.length > 8192)
      return answer(400, { error: "AT delegation token required" });
    const space = spaceUri();
    // Only use the untrusted issuer after the authority has verified the token below.
    const did = delegationIssuer(input.delegationToken, space);
    if (input.operation === "sync") {
      // A member's page asks for this every 30 seconds at most; one household gets one try a minute,
      // failed or not, so a loop cannot keep the shared Space rescanning.
      const { data: allowed, error: throttleError } = await admin.rpc("claim_member_odp_sync", {
        p_household_id: person.household_id,
      });
      if (throttleError) throw throttleError;
      if (allowed !== true) return answer(200, { ok: true, updated: 0, failed: 0, skipped: true });
      const result = await withMemberSyncLease(admin, async () => {
        const grant = await memberSpaceGrant(space, input.delegationToken as string);
        if (!grant) throw new Error("AT account is not authorized for this Space");
        return syncLinks(admin, space, grant.credential, grant.keypair);
      });
      return answer(200, { ok: true, ...result });
    }
    // Linking and refreshing belong to the profile's owner, as on the newer path (bindOwnedProfile):
    // checked before anything is asked of the Space authority or written here.
    const { data: existingLink, error: existingLinkError } = await admin
      .from("odp_profile_links")
      .select(`${LINK_FIELDS},author_user_id`)
      .eq("household_id", person.household_id)
      .maybeSingle();
    if (existingLinkError) throw existingLinkError;
    if (
      !(await mayOwnProfileLink(
        admin,
        existingLink,
        person.household_id as string,
        userData.user.id,
        person.position as number,
      ))
    )
      return answer(403, { error: NOT_OWNER });
    const grant = await memberSpaceGrant(space, input.delegationToken);
    if (!grant) return answer(403, { error: "AT account is not authorized for this Space" });
    const { keypair } = grant;
    if (input.operation === "refreshOwn") {
      if (!existingLink || existingLink.did !== did || existingLink.space_uri !== null)
        return answer(409, { error: `This AT account is not linked to your profile on ${appName()}` });
      await projectLink(admin, existingLink as Linked, space, grant.credential, keypair);
      const { data: refreshed, error: refreshError } = await admin
        .from("odp_profile_links")
        .select("active")
        .eq("household_id", person.household_id)
        .single();
      if (refreshError) throw refreshError;
      return answer(200, { ok: true, active: refreshed.active });
    }
    const host = await repoHost(did);
    const profiles = await requireAtRecord(did, PROFILE, space, grant.credential, keypair, host);
    const listings = await requireAtRecord(did, LISTING, space, grant.credential, keypair, host);
    const profile = profiles.find(
      (item) => item.rkey === "self" && item.value["$type"] === PROFILE,
    );
    const listing = ownListing(
      listings.filter(
        (item) =>
          item.value["$type"] === LISTING &&
          matchesListingTarget(item.value["profile"], `${space}/${did}/${PROFILE}/self`),
      ),
      `${space}/${did}/${LISTING}`,
      existingLink?.listing_uri,
    );
    if (!profile || !listing)
      return answer(409, { error: "Save your AT profile and listing first" });
    if (!validRoster(profile.value["people"]))
      return answer(409, { error: "Give each AT profile member a stable identity before linking" });
    const { data: ownerLink, error: ownerLinkError } = await admin
      .from("odp_member_links")
      .select("member_key")
      .eq("person_id", account.person_id)
      .maybeSingle();
    if (ownerLinkError) throw ownerLinkError;
    const sourcePeople = Array.isArray(profile.value["people"])
      ? (profile.value["people"] as Value[])
      : [];
    const selectedKey = typeof input.ownerMemberKey === "string" ? input.ownerMemberKey : "";
    if (!selectedKey || selectedKey.length > 80 || ownerMemberIndex(sourcePeople, selectedKey) < 0)
      return answer(409, { error: "Choose which member of the AT profile is you before linking" });
    if (ownerLink?.member_key && ownerLink.member_key !== selectedKey)
      return answer(409, {
        error: `Your account on ${appName()} is already linked to a different AT profile member`,
      });
    if (existingLink?.did && existingLink.did !== did)
      return answer(409, {
        error: `This profile on ${appName()} is already linked to another AT account`,
      });
    if (existingLink?.space_uri)
      return answer(409, { error: `Reload ${appName()} to use the profile's own Space` });
    if (!validRoster(profile.value["people"]))
      return answer(409, {
        error:
          `This AT profile needs a stable member key for each person before ${appName()} can link it`,
      });
    const roster = profile.value["people"];
    if (!(await reconcileMembers(admin, person.household_id, roster)))
      return answer(409, { error: "A signed-in member is missing from the AT profile" });
    const { error: linkError } = await admin.from("odp_profile_links").upsert(
      {
        household_id: person.household_id,
        did,
        profile_uri: `${space}/${did}/${PROFILE}/self`,
        listing_uri: `${space}/${did}/${LISTING}/${listing.rkey}`,
        author_user_id: userData.user.id,
        active: false,
        last_seen_at: new Date().toISOString(),
      },
      { onConflict: "household_id" },
    );
    if (linkError)
      return answer(409, { error: "This AT account is already linked to another profile" });
    const { error: ownerMappingError } = await admin.from("odp_member_links").upsert(
      {
        person_id: account.person_id,
        household_id: person.household_id,
        member_key: selectedKey,
      },
      { onConflict: "person_id" },
    );
    if (ownerMappingError) throw ownerMappingError;
    await projectLink(
      admin,
      {
        household_id: person.household_id,
        did,
        listing_uri: `${space}/${did}/${LISTING}/${listing.rkey}`,
      },
      space,
      grant.credential,
      keypair,
    );
    return answer(200, { ok: true, did });
  } catch (error) {
    if (error instanceof HomeBusy) return answer(error.status, { code: error.code, error: error.message });
    console.error(error);
    return answer(503, { error: "Could not link the AT account. Try again." });
  }
}

if (import.meta.main) Deno.serve(handle);
