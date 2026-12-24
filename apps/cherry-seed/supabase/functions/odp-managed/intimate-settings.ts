import { type SupabaseClient } from "@supabase/supabase-js";
import { connectedApps, ownAppId, currentHome, type App } from "../_shared/owner-spaces.ts";
import { homeById, homeConfig } from "../_shared/homes.ts";
import { appName } from "../_shared/settings.ts";
import {
  emptyIntimateSettings, intimateSettings, newIntimateSpaceUri, readMatchedIntimateTags, readOwnIntimateSpace,
  removeIntimateSpaceRecord, type IntimateSettings, type TagLabel, writeIntimateSpace,
} from "./intimate-space.ts";

export type OwnerSession = { did: string; token: string };
type OpenOwner = (create: boolean) => Promise<OwnerSession | null>;
type Source = { space_uri: string; record_cid: string; suspended: boolean };
type Prepared = {
  owner_did: string | null; source: Source | null; legacy: unknown;
  pending_space_uri: string | null; cleanup_space_uris: string[]; tag_labels: TagLabel[] | null;
  profile_apps: { sharing_mode: "cherishly-only" | "selected" | "all"; app_ids: string[] };
};
type ReadTarget = { person_id: string; owner_did: string; space_uri: string; record_cid: string };

export class IntimateRequestError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

async function prepare(admin: SupabaseClient, userId: string, settings: IntimateSettings | null = null): Promise<Prepared> {
  const { data, error } = await admin.rpc("prepare_intimate_space_settings", { p_user_id: userId, p_settings: settings });
  if (error?.hint === "bad_tags") throw new IntimateRequestError(400, "bad_tags", error.message);
  if (error?.hint === "not_permitted") throw new IntimateRequestError(403, "not_permitted", "A confirmed adult account is required.");
  if (error || !data) throw new Error("Intimate settings could not be prepared");
  return data as Prepared;
}

function checkedSettings(value: unknown, apps: App[], previous?: IntimateSettings): IntimateSettings {
  const settings = intimateSettings(value, previous?.appIds);
  if (!settings || settings.appIds.some((id) => !apps.some((app) => app.id === id)) ||
      (settings.visibility === "reciprocal" && settings.appIds.some((id) => id !== ownAppId())))
    throw new IntimateRequestError(400, "bad_tags", "Check your tags and choose approved apps for the audience you selected.");
  return settings;
}

async function claimWrite(admin: SupabaseClient, userId: string, legacyOnly = false, expectedSpace?: string | null): Promise<string> {
  const { data, error } = await admin.rpc("suspend_intimate_space_settings", {
    p_user_id: userId, p_legacy_only: legacyOnly,
    ...(expectedSpace === undefined ? {} : { p_expected_source_space: expectedSpace, p_check_source: true }),
  });
  if (error) throw new Error("The intimate Space write could not be prepared");
  if (typeof data !== "string") throw new IntimateRequestError(409, "try_again", "Your intimate tags are updating. Try again in a moment.");
  return data;
}

async function releaseWrite(admin: SupabaseClient, userId: string, claim: string): Promise<void> {
  const { error } = await admin.rpc("release_intimate_space_write", { p_user_id: userId, p_claim: claim });
  if (error) console.error("The intimate Space write reservation could not be released");
}

async function removeOldSpaces(session: OwnerSession, spaces: string[]): Promise<void> {
  // Wait for each in-flight deletion before releasing the owner's lease on failure.
  const results = await Promise.allSettled(spaces.map((space) => removeIntimateSpaceRecord(session.did, space, session.token)));
  if (results.some((result) => result.status === "rejected")) throw new Error("A replaced intimate Space could not be retired");
}

async function readLatest(plan: Prepared, session: OwnerSession | null) {
  if (plan.owner_did !== (session?.did ?? null)) throw new Error("Intimate profile identity changed");
  if (!session) return null;
  const { did, token } = session;
  // An unfinished replacement is an owner-only draft. The native gate has no active anchor for it.
  const addresses = [plan.pending_space_uri, ...[...plan.cleanup_space_uris].reverse(), plan.source?.space_uri];
  for (const space of addresses) {
    if (!space) continue;
    const record = await readOwnIntimateSpace(did, space, token);
    if (record) return { space, ...record };
  }
  return null;
}

async function saveSettings(admin: SupabaseClient, userId: string, requested: unknown, apps: App[], open: OpenOwner,
  autoMigrate: boolean): Promise<IntimateSettings> {
  const initial = await prepare(admin, userId);
  const previous = autoMigrate ? intimateSettings(initial.legacy) : null;
  // A stale read that discovers legacy settings must never overwrite a concurrent owner's save.
  if (autoMigrate && (!previous || initial.source || initial.pending_space_uri))
    return (await readLatest(initial, initial.owner_did ? await open(false) : null))?.settings ?? previous ?? emptyIntimateSettings();
  const usePreviousApps = !autoMigrate && !!requested && typeof requested === "object" && !("appIds" in requested);
  const previewSpace = initial.pending_space_uri ?? initial.source?.space_uri ?? null;
  const existing = usePreviousApps && previewSpace ? await readLatest(initial, await open(false)) : null;
  const candidate = checkedSettings(autoMigrate ? previous : requested, apps,
    existing?.settings ?? intimateSettings(initial.legacy) ?? undefined);
  await prepare(admin, userId, candidate);
  const session = await open(true);
  if (!session) throw new IntimateRequestError(409, "connect_space", `Open intimate tags in ${appName()} to set up your own Space first.`);
  const claim = await claimWrite(admin, userId, autoMigrate, usePreviousApps ? previewSpace : undefined);
  const scope = { p_user_id: userId, p_owner_did: session.did, p_claim: claim };
  try {
    const plan = await prepare(admin, userId);
    const latest = await readLatest(plan, session);
    const legacy = intimateSettings(plan.legacy);
    if (autoMigrate && (!legacy || plan.source || plan.pending_space_uri))
      return latest?.settings ?? legacy ?? emptyIntimateSettings();
    const settings = autoMigrate ? checkedSettings(legacy, apps) : candidate;
    const validated = await prepare(admin, userId, settings);
    if (!validated.tag_labels) throw new Error("Intimate tag labels are unavailable");
    const tagLabels = validated.tag_labels;

    let space = plan.pending_space_uri;
    let cid = latest?.space === space && JSON.stringify(latest.settings) === JSON.stringify(settings) &&
      latest.tagLabels.every(({ id, label }, index) => tagLabels[index]?.id === id && tagLabels[index]?.label === label)
      ? latest.cid : null;
    if (!space || !cid) {
      space = newIntimateSpaceUri(session.did);
      const staged = await admin.rpc("stage_intimate_space_write", { ...scope, p_space_uri: space,
        p_expected_pending: plan.pending_space_uri });
      if (staged.error) throw new Error("Could not reserve the new intimate Space address");
      cid = await writeIntimateSpace(session.did, space, session.token, settings, tagLabels);
    }

    const obsolete = [...new Set([plan.source?.space_uri, plan.pending_space_uri, ...plan.cleanup_space_uris])].filter(
      (old): old is string => Boolean(old && old !== space),
    );
    await removeOldSpaces(session, obsolete);
    const saved = await admin.rpc("finish_intimate_space_settings", {
      ...scope, p_space_uri: space, p_record_cid: cid, p_settings: settings, p_deleted_space_uris: obsolete,
    });
    if (saved.error) throw new Error("The newly saved intimate Space could not be confirmed");
    return settings;
  } finally { await releaseWrite(admin, userId, claim); }
}

export async function ownerIntimateSettings(admin: SupabaseClient, userId: string, open: OpenOwner,
  save: boolean, input: unknown, canMigrate: boolean) {
  const [apps, plan] = await Promise.all([connectedApps(), prepare(admin, userId)]);
  const appChoices = apps.filter(({ id }) => id === ownAppId() || plan.profile_apps.sharing_mode === "all" ||
    plan.profile_apps.app_ids.includes(id)).map(({ id, name }) => ({ id, name }));
  if (save || (canMigrate && plan.legacy && !plan.pending_space_uri)) {
    const settings = await saveSettings(admin, userId, input, apps, open, !save);
    return { ok: true, settings, apps: appChoices };
  }
  const current = plan.source || plan.pending_space_uri || plan.cleanup_space_uris.length
    ? await readLatest(plan, await open(false)) : null;
  if ((plan.source || plan.pending_space_uri) && !current && !plan.legacy)
    throw new IntimateRequestError(409, "source_changed", "Your intimate tags could not be loaded from your Space. Try again.");
  const settings = current?.settings ?? intimateSettings(plan.legacy) ?? emptyIntimateSettings();
  return { ok: true, settings, apps: appChoices };
}

const spacesOf = (plan: Prepared): string[] =>
  [...new Set([plan.source?.space_uri, plan.pending_space_uri, ...plan.cleanup_space_uris])]
    .filter((space): space is string => Boolean(space));

/** The Spaces that hold the member's intimate tags, while the settings still know them. */
export const intimateSpacesOf = async (admin: SupabaseClient, userId: string): Promise<string[]> =>
  spacesOf(await prepare(admin, userId));

/**
 * Forgets the settings and removes their Spaces. For an account only its owner's browser can write to,
 * `open` is null: the settings go here and the addresses are returned for the browser to remove.
 */
export async function retireIntimateSettings(admin: SupabaseClient, userId: string, open: OpenOwner | null): Promise<string[]> {
  const claim = await claimWrite(admin, userId);
  try {
    const plan = await prepare(admin, userId);
    const spaces = spacesOf(plan);
    if (spaces.length && open) {
      const session = await open(false);
      if (!session || session.did !== plan.owner_did) throw new Error("The intimate Space owner identity is unavailable");
      await removeOldSpaces(session, spaces);
    }
    const cleared = await admin.rpc("clear_intimate_space_settings", {
      p_user_id: userId, p_owner_did: plan.owner_did, p_claim: claim, p_deleted_space_uris: spaces,
    });
    if (cleared.error) throw new Error("The intimate Space could not be retired");
    return spaces;
  } finally { await releaseWrite(admin, userId, claim); }
}

export async function viewIntimateTags(admin: SupabaseClient, userId: string, open: OpenOwner, ids: unknown) {
  if (!Array.isArray(ids) || ids.length > 12 || ids.some((id) => typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,96}$/.test(id)))
    throw new IntimateRequestError(400, "bad_profile", "Choose the people whose profiles you want to open.");
  const targets = async (): Promise<ReadTarget[]> => {
    const { data, error } = await admin.rpc("intimate_space_read_targets", {
      p_reader_user_id: userId, p_app_id: ownAppId(), p_target_people: [...new Set(ids)],
    });
    if (error) throw new Error("Intimate tag access could not be confirmed");
    return data as ReadTarget[];
  };
  const candidates = await targets();
  if (!candidates.length) return { ok: true, tagsByPerson: {} };
  const session = await open(false);
  if (!session) return { ok: true, tagsByPerson: {} };
  // An owner may live on a different home than the reader; read each record where it is kept.
  const owners = await admin.from("odp_managed_accounts").select("did,home").in("did", [...new Set(candidates.map((t) => t.owner_did))]);
  if (owners.error) throw new Error("Intimate tag access could not be confirmed");
  const config = homeConfig();
  const homeOf = (did: string) => {
    const row = owners.data?.find((item) => item.did === did);
    return row ? homeById(config, row.home as string).endpoints : currentHome();
  };
  const results = await Promise.all(candidates.map(async (target) => ({
    ...target, tags: await readMatchedIntimateTags(target.owner_did, target.space_uri, target.record_cid, session.token,
      homeOf(target.owner_did)).catch(() => null),
  })));
  // The match or consent can change between asking the PDS and returning the result.
  const current = await targets();
  const tagsByPerson = Object.fromEntries(results.flatMap((entry) => entry.tags && current.some((target) =>
    target.person_id === entry.person_id && target.owner_did === entry.owner_did &&
    target.space_uri === entry.space_uri && target.record_cid === entry.record_cid) ? [[entry.person_id, entry.tags]] : []));
  return { ok: true, tagsByPerson };
}
