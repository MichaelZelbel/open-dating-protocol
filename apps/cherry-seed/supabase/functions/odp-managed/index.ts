import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { claimOwnerLease } from "../_shared/owner-lease.ts";
import { P256Keypair } from "@atproto/crypto";
import { patchProfileInterests, type InterestChange } from "./assistant-interests.ts";
import {
  canonicalPolicy, connectedApps, currentHome, ensureOwnerSpace,
  getSpacePolicy, ownAppId, ownerSpaceUri, pdsJson, PROFILE_COLLECTION, selectApps, setSpacePolicy, withHome,
  SpaceRequestError, type App, type NativePolicy, type Sharing,
} from "../_shared/owner-spaces.ts";
import { LINK_COLUMNS, migrateManagedLink, moveExistingOwner, ownRecord, removeOwnedProfileSource, type OwnerLink } from "./migrate-owner.ts";
import { homeById, homeConfig, type Home, type HomeConfig } from "../_shared/homes.ts";
import { webhookToken } from "../_shared/settings.ts";
import {
  backupStatus, dropSealedIntimate, enrollBackup, finishTakeover, sealIntimate, takenOver, withdrawBackup,
  type BackupContext, type BackupHome, type StandbyState,
} from "./backup-adapter.ts";
import { isStandbyClient, recoveryKeypair } from "./standby.ts";
import { identityBridge, plcDirectory } from "../_shared/lab.ts";
import { acceptedOrigin, PRODUCTION_ORIGIN } from "../_shared/origins.ts";
import { IntimateRequestError, ownerIntimateSettings, retireIntimateSettings, viewIntimateTags } from "./intimate-settings.ts";

const cors = {
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS",
  "content-type": "application/json",
  "cache-control": "no-store",
};
const bytes = (value: Uint8Array) => btoa(String.fromCharCode(...value));
const fromBytes = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

type Secret = {
  password: string; recoveryKey: string; recoveryDid: string; standby?: StandbyState;
  /** A takeover that is recorded but not yet finished (sealed intimate settings, dead key, standby told). */
  pendingTakeover?: { homeId: string; deadKeys: string[]; intimate?: string };
  /** After a failed attempt to start a copy, do not try again before this time (ms). */
  standbyRetryAt?: number;
};
type Managed = {
  user_id: string; did: string | null; handle: string; encrypted_secret: string;
  sharing_mode?: Sharing["mode"]; sharing_app_ids?: string[]; sharing_client_ids?: string[];
  directory_pending?: boolean;
  home?: string; backup_home?: string | null; backup_enabled?: boolean; backup_enrolled_at?: string | null;
};
const MANAGED_COLUMNS = "user_id,did,handle,encrypted_secret,sharing_mode,sharing_app_ids,sharing_client_ids,directory_pending,home,backup_home,backup_enabled,backup_enrolled_at";
type Input = { operation?: string; profileId?: string; householdId?: unknown; people?: unknown; key?: unknown;
  mode?: unknown; appIds?: unknown; settings?: unknown; personIds?: unknown;
  enabled?: unknown; backupHome?: unknown };
type ManagedUser = { id: string; email?: string; email_confirmed_at?: string };

async function key(): Promise<CryptoKey> {
  const raw = Deno.env.get("ODP_MANAGED_ENCRYPTION_KEY");
  if (!raw || fromBytes(raw).length !== 32) throw new Error("Managed identity encryption key is unavailable");
  return crypto.subtle.importKey("raw", fromBytes(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function encrypt(secret: Secret): Promise<string> {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(secret));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, await key(), data));
  return `${bytes(nonce)}.${bytes(sealed)}`;
}
async function decrypt(sealed: string): Promise<Secret> {
  const [n, c] = sealed.split(".");
  if (!n || !c) throw new Error("Managed identity secret is incomplete");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBytes(n) }, await key(), fromBytes(c));
  const parsed = JSON.parse(new TextDecoder().decode(plain)) as Secret;
  if (!parsed.password || !parsed.recoveryKey || !parsed.recoveryDid) throw new Error("Managed identity secret is invalid");
  return parsed;
}

async function xrpc(path: string, body: unknown, token?: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${currentHome().pdsUrl}/xrpc/${path}`, {
    method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(10000),
  });
  const value = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(`PDS ${path} failed (${response.status})`);
  return value;
}

/** The home's admission service refused because it is still working on this member's earlier request. */
class AccountBusy extends Error {}
/** Pauses between tries of a busy admission, and the most time one admission may spend waiting (tests shorten both). */
export const accountRetry = { delaysMs: [150, 300, 600, 1000, 1500, 2000, 3000], budgetMs: 12_000 };

async function accountRequest(path: string, token: string, body: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`${currentHome().accounts}${path}`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-odp-client": ownAppId() },
    body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(10000),
  });
  const value = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    // The admission service runs one admission per member at a time and says so with this exact 409.
    if (response.status === 409 && /admission is already in progress/i.test(String(value.error ?? ""))) throw new AccountBusy(`Space admission ${path} is in progress`);
    throw new Error(`Space admission ${path} failed (${response.status})`);
  }
  return value;
}

const admissionsInFlight = new Map<string, Promise<Record<string, unknown>>>();
/**
 * Admits the signed-in member to the home's Space. A page load makes several calls at once and each one
 * admits the same member: calls in this process share one admission, and a call the home still answers
 * "in progress" (another process is admitting) waits and asks again, with a new delegation token each time
 * because the home accepts a token only once. Admitting twice is harmless. Only this endpoint is retried.
 */
function admitMember(bearer: string, accessJwt: string): Promise<Record<string, unknown>> {
  const key = `${currentHome().accounts} ${bearer}`;
  const running = admissionsInFlight.get(key);
  if (running) return running;
  const delays = accountRetry.delaysMs.slice();
  const started = Date.now();
  const run = (async () => {
    for (let attempt = 0; ; attempt++) {
      try { return await accountRequest("/v1/admit", bearer, { delegationToken: await sharedDelegation(accessJwt) }); }
      catch (error) {
        if (!(error instanceof AccountBusy)) throw error;
        const wait = (delays[attempt] ?? 0) * (0.5 + Math.random());
        if (attempt >= delays.length || Date.now() - started + wait > accountRetry.budgetMs) throw error;
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
  })().finally(() => admissionsInFlight.delete(key));
  admissionsInFlight.set(key, run);
  return run;
}

async function sharedDelegation(accessJwt: string): Promise<string> {
  const delegation = await pdsJson("com.atproto.space.getDelegationToken", accessJwt, { space: currentHome().sharedSpace });
  if (typeof delegation.token !== "string" || !delegation.token) throw new Error("Space delegation was not issued");
  return delegation.token;
}

async function loadManagedAccount(admin: SupabaseClient, userId: string): Promise<Managed | null> {
  const { data, error } = await admin.from("odp_managed_accounts")
    .select(MANAGED_COLUMNS).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return data;
}

class ManagedIdentityBusy extends Error {}
/** The standby took the account over and Cherishly has recorded the new home: run the request again. */
class HomeChanged extends Error {}

function activateManagedIdentity(admin: SupabaseClient, user: ManagedUser, bearer: string, current: Managed | null) {
  const config = homeConfig();
  // A new account gets the configured primary home and default backup; an existing one keeps
  // the home it was created on (never replaced, so its DID stays valid).
  const home = current ? homeById(config, current.home) : config.primary;
  return withHome(home.endpoints, () => activateInHome(admin, user, bearer, current, config, home));
}

async function activateInHome(admin: SupabaseClient, user: ManagedUser, bearer: string, current: Managed | null,
  config: HomeConfig, home: Home) {
  // A home's server limits the part before its domain (a stock PDS allows 18 characters), so a new
  // handle is "c-" and 16 characters of the login's id. Handles made before that stay as they are.
  const compact = user.id.replaceAll("-", "");
  const handle = `c-${compact.slice(0, 16)}.${home.handleDomain}`;
  const earlierHandle = `c-${compact}.${home.handleDomain}`;
  let managed = current;
  if (!managed) {
    if (!user.email || !user.email_confirmed_at) throw new Error("A confirmed email is required for a portable account");
    const random = crypto.getRandomValues(new Uint8Array(36));
    const recovery = await P256Keypair.create({ exportable: true });
    const record: Managed = { user_id: user.id, did: null, handle, home: home.id,
      backup_home: config.defaultBackup?.id ?? null, backup_enabled: true,
      encrypted_secret: await encrypt({ password: bytes(random), recoveryKey: bytes(await recovery.export()), recoveryDid: recovery.did() }) };
    const inserted = await admin.from("odp_managed_accounts").insert(record).select(MANAGED_COLUMNS).single();
    if (inserted.error) {
      if (inserted.error.code === "23505") throw new ManagedIdentityBusy();
      throw inserted.error;
    }
    managed = inserted.data;
  }
  if (!managed.did && managed.handle !== handle && managed.handle !== earlierHandle) throw new Error("Managed identity handle mismatch");
  const credentials = await decrypt(managed.encrypted_secret);
  let session: Record<string, unknown> | null = null;
  if (!managed.did) {
    // Prove possession when account creation succeeded before the database update completed.
    session = await xrpc("com.atproto.server.createSession", { identifier: managed.did ?? managed.handle, password: credentials.password }).catch(() => null);
    if (!session) {
      const invite = await accountRequest("/v1/invites", bearer, {});
      if (invite.pdsUrl !== home.pdsUrl || typeof invite.inviteCode !== "string") throw new Error("Unexpected account host");
      await xrpc("com.atproto.server.createAccount", {
        handle: managed.handle, email: user.email, password: credentials.password,
        inviteCode: invite.inviteCode, recoveryKey: credentials.recoveryDid,
      });
      session = await xrpc("com.atproto.server.createSession", { identifier: managed.handle, password: credentials.password });
    }
    if (typeof session.did !== "string") throw new Error("PDS returned no identity");
    const saved = await admin.from("odp_managed_accounts").update({ did: session.did }).eq("user_id", user.id).is("did", null);
    if (saved.error) throw saved.error;
    managed.did = session.did;
  }
  // Members are identified by their DID, which never changes; the handle changes in a takeover.
  try { session ??= await xrpc("com.atproto.server.createSession", { identifier: managed.did, password: credentials.password }); }
  catch (error) {
    // The home may be gone and a standby may have taken the account over: if so, move to the new home.
    if (await recordTakeover(admin, config, managed, credentials, managed.did)) throw new HomeChanged();
    throw error;
  }
  if (!managed.did || session.did !== managed.did || typeof session.accessJwt !== "string") throw new Error("PDS session identity mismatch");
  await finishPendingTakeover(admin, config, managed, credentials, managed.did, session.accessJwt);
  return { managed, credentials, did: managed.did, token: session.accessJwt };
}

const toBackupHome = ({ id, name, pdsUrl, endpoints, standbyToken }: Home): BackupHome =>
  ({ id, name, pdsUrl, accounts: endpoints.accounts, standbyToken });

/** The member's chosen backup home, or null when they switched the backup off or none is set. */
function chosenBackup(config: HomeConfig, managed: Managed): Home | null {
  if (managed.backup_enabled === false) return null;
  const id = managed.backup_home ?? config.defaultBackup?.id;
  // Never the home that already holds the profile: that copy would be lost with it.
  const others = config.backups.filter((home) => home.id !== (managed.home ?? config.primary.id));
  // With no stored choice and the default now being the member's own home (after a takeover), any other offered home.
  return others.find((home) => home.id === id) ?? (managed.backup_home || !config.defaultBackup ? null : others[0] ?? null);
}

function backupOptions(config: HomeConfig, managed: Managed | null): Home[] {
  const own = managed?.home ?? config.primary.id;
  return config.backups.filter((home) => home.id !== own);
}

async function backupContext(admin: SupabaseClient, managed: Managed, credentials: Secret, did: string, token: string): Promise<BackupContext> {
  const state = credentials.standby ??= {};
  return {
    did, token, state, recovery: await recoveryKeypair(fromBytes(credentials.recoveryKey)),
    save: async () => {
      managed.encrypted_secret = await encrypt(credentials);
      const saved = await admin.from("odp_managed_accounts").update({ encrypted_secret: managed.encrypted_secret }).eq("user_id", managed.user_id);
      if (saved.error) throw saved.error;
    },
  };
}

async function markCopy(admin: SupabaseClient, managed: Managed, enrolled: boolean) {
  const at = enrolled ? new Date().toISOString() : null;
  const saved = await admin.from("odp_managed_accounts").update({ backup_enrolled_at: at }).eq("user_id", managed.user_id);
  if (saved.error) throw saved.error;
  managed.backup_enrolled_at = at;
}

/** Already-saved intimate tags go to the standby too, sealed to Cherishly's own key. Best effort. */
async function sealExistingIntimate(admin: SupabaseClient, managed: Managed, did: string, backup: Home) {
  try {
    const open = intimateOwnerSession(admin, { id: managed.user_id });
    const own = await ownerIntimateSettings(admin, managed.user_id, open, false, null, false) as { settings?: { tags?: unknown[] } };
    if (own.settings?.tags?.length) await sealIntimate(did, toBackupHome(backup), own.settings);
  } catch (error) { console.error("The intimate settings could not be sealed for the backup", error); }
}

/** One request at a time works on a member's identity entry and Space policy (the sharing code's lease). */
async function withOwnerLease<T>(admin: SupabaseClient, userId: string, run: () => Promise<T>): Promise<T | null> {
  const claimed = await claimOwnerLease(admin, userId);
  if (!claimed) return null;
  try { return await run(); }
  finally {
    const released = await admin.rpc("finish_odp_owner_migration", { p_user_id: userId, p_claimed: claimed });
    if (released.error) console.error("Could not release the backup lease", released.error);
  }
}

/** Starts the copy when one is wanted and none exists yet. Never blocks the member, and never hammers a sick standby. */
async function ensureBackup(admin: SupabaseClient, config: HomeConfig, managed: Managed, credentials: Secret, did: string, token: string) {
  const backup = chosenBackup(config, managed);
  if (!backup || managed.backup_enrolled_at) return;
  if (credentials.standbyRetryAt && credentials.standbyRetryAt > Date.now()) return;
  try {
    await withOwnerLease(admin, managed.user_id, async () => {
      const ctx = await backupContext(admin, managed, credentials, did, token);
      try {
        await enrollBackup(ctx, toBackupHome(backup));
        await markCopy(admin, managed, true);
        delete credentials.standbyRetryAt;
        await ctx.save();
      } catch (error) {
        credentials.standbyRetryAt = Date.now() + 5 * 60_000;
        await ctx.save().catch(() => {});
        throw error;
      }
      await sealExistingIntimate(admin, managed, did, backup);
    });
  } catch (error) { console.error("Backup copy could not be started", error); }
}

/** After a change to the intimate settings: keep the sealed copy at the standby in step with them. */
async function sealIntimateCopy(config: HomeConfig, managed: Managed | null, settings: unknown | null) {
  const backup = managed?.did && managed.backup_enrolled_at ? chosenBackup(config, managed) : null;
  if (!managed?.did || !backup) return;
  try {
    const tags = (settings as { tags?: unknown[] } | null)?.tags;
    if (tags?.length) await sealIntimate(managed.did, toBackupHome(backup), settings);
    else await dropSealedIntimate(managed.did, toBackupHome(backup));
  } catch (error) { console.error("The sealed intimate copy could not be updated", error); }
}

/**
 * The copies of an account are removed with the profile: every standby it was ever enrolled with. A
 * standby that cannot be reached must not stop a member deleting their profile; its key and read
 * access are removed first, and what could not be removed is logged.
 */
async function removeAllCopies(admin: SupabaseClient, config: HomeConfig, managed: Managed, credentials: Secret, did: string, token: string) {
  const slots = Object.keys(credentials.standby ?? {});
  if (!slots.length) return;
  const ctx = await backupContext(admin, managed, credentials, did, token);
  for (const id of slots) {
    const home = config.homes.find((item) => item.id === id);
    if (!home) { console.error(`A backup copy at ${id} could not be removed: that home is no longer configured`); continue; }
    try { await withdrawBackup(ctx, toBackupHome(home)); }
    catch (error) { console.error(`The backup copy at ${id} could not be removed; it must be removed by hand`, error); }
  }
  await markCopy(admin, managed, false);
}

/**
 * Has a standby taken this account over because its home is gone? Then Cherishly records the new home,
 * the new handle and the new password (the DID is the member's identity and does not change) in one
 * write, keeping everything the rest of the move needs (the delivery key, the sealed intimate settings,
 * the dead home's key) until `finishPendingTakeover` has done it on the next sign-in.
 */
async function recordTakeover(admin: SupabaseClient, config: HomeConfig, managed: Managed, credentials: Secret, did: string): Promise<boolean> {
  for (const [id, slot] of Object.entries(credentials.standby ?? {})) {
    const home = config.homes.find((item) => item.id === id);
    if (!home) continue;
    let took;
    try { took = await takenOver(did, toBackupHome(home), slot); }
    catch (error) { console.error("The standby could not be asked about a takeover", error); continue; }
    if (!took) continue;
    // The standby's word is not enough: the identity itself must now point at that home.
    const docResponse = await fetch(`${plcDirectory()}/${did}`, { redirect: "error", signal: AbortSignal.timeout(10_000) }).catch(() => null);
    const doc = (docResponse?.ok ? await docResponse.json().catch(() => ({})) : {}) as { service?: { id: string; serviceEndpoint: string }[] };
    const endpoint = doc.service?.find((item) => item.id.endsWith("#atproto_pds"))?.serviceEndpoint;
    if (!endpoint || new URL(endpoint).origin !== home.pdsUrl) {
      console.error("A standby reported a takeover that the identity entry does not show"); continue;
    }
    const intimate = took.sealed["intimate"];
    const next: Secret = { ...credentials, password: took.credentials.password,
      pendingTakeover: { homeId: home.id, deadKeys: slot.deadKeys ?? [], ...(intimate ? { intimate: bytes(intimate) } : {}) } };
    const saved = await admin.from("odp_managed_accounts").update({
      handle: took.credentials.handle, home: home.id, encrypted_secret: await encrypt(next), backup_home: null, backup_enrolled_at: null,
      // the new home's directory has not heard of this member yet: the next profile action republishes
      directory_pending: true,
    }).eq("user_id", managed.user_id).eq("did", did).select("user_id");
    if (saved.error) throw saved.error;
    if (!saved.data?.length) throw new Error("The takeover could not be recorded");
    return true;
  }
  return false;
}

/**
 * On the new home, with a working session: bring back the sealed intimate settings, remove the dead
 * home's key, tell the standby it is done. Anything that fails stays pending and is tried again at the
 * next sign-in; the standby is told last, so nothing it holds is deleted before it has been used.
 */
async function finishPendingTakeover(admin: SupabaseClient, config: HomeConfig, managed: Managed, credentials: Secret, did: string, token: string) {
  const pending = credentials.pendingTakeover;
  const home = pending ? config.homes.find((item) => item.id === pending.homeId) : undefined;
  if (!pending || !home || managed.home !== home.id) return;
  try {
    if (pending.intimate) {
      const settings = JSON.parse(new TextDecoder().decode(fromBytes(pending.intimate)));
      await ownerIntimateSettings(admin, managed.user_id, () => Promise.resolve({ did, token }), true, settings, true);
      delete pending.intimate;
    }
    await finishTakeover({ did, recovery: await recoveryKeypair(fromBytes(credentials.recoveryKey)) }, toBackupHome(home), pending.deadKeys);
    delete credentials.pendingTakeover;
    if (credentials.standby) delete credentials.standby[pending.homeId]; // a copy enrolled since stays
  } catch (error) { console.error("The takeover is not finished yet and will be completed at the next sign-in", error); }
  managed.encrypted_secret = await encrypt(credentials);
  const saved = await admin.from("odp_managed_accounts").update({ encrypted_secret: managed.encrypted_secret }).eq("user_id", managed.user_id);
  if (saved.error) console.error("The takeover progress could not be saved", saved.error);
}

async function homeSettingsView(config: HomeConfig, managed: Managed | null) {
  const choice = managed ? chosenBackup(config, managed) : config.defaultBackup;
  const brief = ({ id, name }: Home) => ({ id, name });
  let lastCopiedAt: string | null = null;
  if (choice && managed?.did && managed.backup_enrolled_at) {
    try {
      const status = await backupStatus(managed.did, toBackupHome(choice));
      if (status?.lastSyncedAt) lastCopiedAt = new Date(status.lastSyncedAt).toISOString();
    } catch (error) { console.error("The backup status could not be read", error); }
  }
  return {
    ok: true, managed: Boolean(managed?.did),
    primary: brief(managed ? homeById(config, managed.home) : config.primary),
    backup: { enabled: Boolean(choice), home: choice ? brief(choice) : null,
      active: Boolean(choice && managed?.backup_enrolled_at), lastCopiedAt },
    options: backupOptions(config, managed).map(brief),
  };
}

async function changeBackup(admin: SupabaseClient, config: HomeConfig, managed: Managed, credentials: Secret, token: string,
  input: Input, answer: (status: number, value: unknown) => Response): Promise<Response> {
  if (input.enabled !== undefined && typeof input.enabled !== "boolean")
    return answer(400, { error: "Choose whether to keep a backup." });
  const enabled = input.enabled ?? managed.backup_enabled !== false;
  const options = backupOptions(config, managed);
  let backupHome = managed.backup_home ?? config.defaultBackup?.id ?? null;
  if (input.backupHome !== undefined) {
    if (typeof input.backupHome !== "string" || !options.some((home) => home.id === input.backupHome))
      return answer(400, { error: "Choose one of the available backup places." });
    backupHome = input.backupHome;
  }
  const previous = chosenBackup(config, managed);
  // The stored choice may name a home that is no longer offered; fall back to an offered one.
  const next = enabled ? options.find((home) => home.id === backupHome) ?? options[0] ?? null : null;
  if (enabled && !next) return answer(409, { error: "No backup place is available right now." });
  backupHome = next?.id ?? backupHome;
  const did = managed.did;
  if (!did) return answer(409, { error: "Your profile is not created yet." });
  const changed = previous?.id !== next?.id;
  const result = await withOwnerLease(admin, managed.user_id, async () => {
  const ctx = await backupContext(admin, managed, credentials, did, token);
  // Switching to another home: the new copy is made first and takes the old one's place; switching off
  // removes the copy. Either way the old copy is deleted, with the standby's signed receipt checked.
  if (next && (changed || !managed.backup_enrolled_at)) {
    await enrollBackup(ctx, toBackupHome(next), previous && previous.id !== next.id ? toBackupHome(previous) : undefined);
    await sealExistingIntimate(admin, managed, did, next);
  }
  for (const home of config.homes) {
    if (home.id !== next?.id && credentials.standby?.[home.id]) {
      // An old standby that cannot be reached must not stop a switch: its key and read access go first.
      try { await withdrawBackup(ctx, toBackupHome(home)); }
      catch (error) { console.error(`The old copy at ${home.id} could not be removed; it must be removed by hand`, error); }
    }
  }
  const saved = await admin.from("odp_managed_accounts").update({
    backup_enabled: enabled, backup_home: backupHome,
    backup_enrolled_at: next ? new Date().toISOString() : null,
  }).eq("user_id", managed.user_id);
  if (saved.error) throw saved.error;
  managed.backup_enabled = enabled; managed.backup_home = backupHome;
  managed.backup_enrolled_at = next ? new Date().toISOString() : null;
  return true;
  });
  if (result === null) return answer(409, { error: "Your backup is being updated. Try again in a moment." });
  return answer(200, await homeSettingsView(config, managed));
}

function intimateOwnerSession(admin: SupabaseClient, user: ManagedUser, bearer?: string) {
  return async (create: boolean) => {
    const managed = await loadManagedAccount(admin, user.id);
    if (!managed?.did && (!create || !bearer)) return null;
    const session = await activateManagedIdentity(admin, user, bearer ?? "", managed);
    // A joined partner needs their own admitted DID for cross-app proofs. This enrolls a person
    // without writing a copy of their household's ordinary dating profile in the admission Space.
    if (create && bearer) await admitMember(bearer, session.token);
    return session;
  };
}

function intimateResponseError(error: unknown, answer: (status: number, value: unknown) => Response) {
  if (error instanceof IntimateRequestError) return answer(error.status, { code: error.code, error: error.message });
  if (error instanceof HomeChanged) return answer(409, { code: "home_changed", error: "Your profile moved to another home. Try again." });
  if (error instanceof ManagedIdentityBusy || error instanceof AccountBusy)
    return answer(409, { code: "try_again", error: "Your Space is being prepared. Try again in a moment." });
  console.error("An intimate Space request could not be completed");
  return answer(503, { code: "space_partial", error: "Cherishly could not update your intimate Space. Try again." });
}

function sameApps(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/** The reader identities of the standby homes Cherishly is configured with, and no others. */
const isKnownStandby = (clientId: string) =>
  homeConfig().homes.some((home) => clientId === `${home.endpoints.accounts}/v1/standby/client-metadata.json`);
// Anything that looks like a standby reader is hidden from the member's app choices; only configured ones are kept.
const withoutStandby = (clientIds: readonly string[]) => clientIds.filter((clientId) => !isStandbyClient(clientId));

function currentSharing(rawNative: NativePolicy, managed: Managed, apps: App[]): Sharing {
  const native = { ...rawNative, allowedApps: withoutStandby(rawNative.allowedApps) };
  const appIds = apps.filter((app) => native.allowedApps.includes(app.clientId)).map(({ id }) => id).sort();
  if (managed.sharing_mode === "all" && sameApps(native.allowedApps, managed.sharing_client_ids ?? []))
    return { mode: "all", appIds };
  if (native.allowedApps.some((cid) => !apps.some((app) => app.clientId === cid)))
    throw new Error("This Space allows an app outside the connected dating app registry");
  return { mode: sameApps(appIds, [ownAppId()]) ? "cherishly-only" : "selected", appIds };
}

/** The protocol-neutral home mode for sharing only with the originating app is `home-only`. */
export const homeSharingMode = (mode: Sharing["mode"]): Sharing["mode"] | "home-only" =>
  mode === "cherishly-only" && ownAppId() !== "cherishly" ? "home-only" : mode;

async function writeSharing(admin: SupabaseClient, managed: Managed, did: string, accessJwt: string, bearer: string,
  sharing: Sharing, policy: NativePolicy): Promise<void> {
  // Disable partner access through the separate intimate gate during an ordinary ACL transition.
  const pending = await admin.from("odp_managed_accounts").update({ directory_pending: true })
    .eq("user_id", managed.user_id).eq("did", did);
  if (pending.error) throw pending.error;
  // A standby home reading the Space for the member's backup stays allowed whatever apps are chosen.
  const present = (await getSpacePolicy(did, accessJwt)).allowedApps;
  const wanted = canonicalPolicy([...policy.allowedApps, ...present.filter(isKnownStandby)]);
  if (!sameApps(present, wanted.allowedApps)) await setSpacePolicy(did, accessJwt, wanted);
  const saved = await admin.from("odp_managed_accounts").update({ sharing_mode: sharing.mode,
    sharing_app_ids: sharing.appIds, sharing_client_ids: policy.allowedApps, directory_pending: true })
    .eq("user_id", managed.user_id).eq("did", did);
  if (saved.error) throw saved.error;
  await accountRequest("/v1/profile-directory", bearer, {
    mode: homeSharingMode(sharing.mode), appIds: sharing.appIds.filter((id) => id !== ownAppId()),
    delegationToken: await sharedDelegation(accessJwt),
  });
  const reflected = await admin.from("odp_managed_accounts").update({ directory_pending: false })
    .eq("user_id", managed.user_id).eq("did", did).eq("sharing_mode", sharing.mode)
    .contains("sharing_app_ids", sharing.appIds).containedBy("sharing_app_ids", sharing.appIds);
  if (reflected.error) throw reflected.error;
}

async function updateSharing(admin: SupabaseClient, managed: Managed, did: string, accessJwt: string,
  bearer: string, input: Input, published: boolean) {
  const claimed = await claimOwnerLease(admin, managed.user_id);
  if (!claimed) return { busy: true } as const;
  try {
    // Re-read both sources inside the same per-owner lease used by migration. A delayed
    // automatic refresh must never undo another request's newer restrictive policy.
    const [native, apps, latest] = await Promise.all([
      getSpacePolicy(did, accessJwt), connectedApps(),
      admin.from("odp_managed_accounts").select(MANAGED_COLUMNS).eq("user_id", managed.user_id).eq("did", did).single(),
    ]);
    if (latest.error) throw latest.error;
    if (!latest.data) throw new Error("Profile account changed during settings update");
    const current = latest.data as Managed;
    let sharing: Sharing;
    if (input.operation === "set-profile-sharing") {
      const link = await admin.from("odp_profile_links").select("household_id")
        .eq("author_user_id", current.user_id).eq("did", did).eq("space_uri", ownerSpaceUri(did))
        .eq("active", true).maybeSingle();
      if (link.error) throw link.error;
      if (!link.data || (await ownRecord(did, ownerSpaceUri(did), PROFILE_COLLECTION, "self", accessJwt))?.$type !== PROFILE_COLLECTION)
        return { notPublished: true } as const;
      const requested = selectApps(input.mode, input.appIds, apps);
      if (!requested) return { invalid: true } as const;
      await writeSharing(admin, current, did, accessJwt, bearer, requested.sharing, requested.policy);
      sharing = requested.sharing;
    } else {
      sharing = currentSharing(native, current, apps);
      if (published && (current.directory_pending || sharing.mode === "all")) {
        const next = selectApps(sharing.mode, sharing.appIds, apps);
        if (next && (current.directory_pending || !sameApps(withoutStandby(native.allowedApps), next.policy.allowedApps))) {
          await writeSharing(admin, current, did, accessJwt, bearer, next.sharing, next.policy);
          sharing = next.sharing;
        }
      }
    }
    return { sharing, apps: apps.map(({ id, name }) => ({ id, name })) } as const;
  } finally {
    const released = await admin.rpc("finish_odp_owner_migration", { p_user_id: managed.user_id, p_claimed: claimed });
    if (released.error) console.error("Could not release the profile sharing claim", released.error);
  }
}

/**
 * Demo only (`identityBridge()`): a member whose sign-in was copied here by the kept demo's bridge owns the profile this
 * instance projected from the shared home. The profile's household becomes theirs and the projection's link names them
 * as author, so the ordinary owner operations work on it. The link keeps its source home: the home's feed still governs
 * it, so a withdrawal made in any instance reaches this one.
 */
async function adoptProjectedProfile(admin: SupabaseClient, userId: string, ownRow: Managed | null,
  answer: (status: number, value: unknown) => Response): Promise<Response> {
  if (!ownRow?.did) return answer(409, { error: "This sign-in has no portable account." });
  const claimed = await claimOwnerLease(admin, userId);
  if (!claimed) return answer(409, { error: "Your profile is updating. Try again in a moment." });
  try {
    const { data: link, error } = await admin.from("odp_profile_links").select("household_id,author_user_id,source_home")
      .eq("did", ownRow.did).maybeSingle();
    if (error) throw error;
    if (!link) return answer(404, { error: "This app has not received your profile yet." });
    if (link.author_user_id === userId) return answer(200, { ok: true, householdId: link.household_id });
    if (link.author_user_id || !link.source_home) return answer(409, { error: "This profile belongs to another account." });
    const { data: person, error: personError } = await admin.from("people").select("id")
      .eq("household_id", link.household_id).order("position").limit(1).maybeSingle();
    if (personError) throw personError;
    if (!person) return answer(409, { error: "The profile has no member to sign in as." });
    // The link goes last: once it names the member, a repeated request has nothing left to do.
    for (const write of [
      admin.from("people").update({ joined: true }).eq("id", person.id),
      admin.from("accounts").update({ person_id: person.id, finished_at: new Date().toISOString() }).eq("user_id", userId),
      admin.from("odp_profile_links").update({ author_user_id: userId })
        .eq("household_id", link.household_id).is("author_user_id", null),
    ]) { const { error: failed } = await write; if (failed) throw failed; }
    return answer(200, { ok: true, householdId: link.household_id });
  } finally {
    const released = await admin.rpc("finish_odp_owner_migration", { p_user_id: userId, p_claimed: claimed });
    if (released.error) console.error("Could not release the profile adoption claim", released.error);
  }
}

async function operatorMigration(admin: SupabaseClient, bearer: string, householdId: unknown,
  answer: (status: number, value: unknown) => Response): Promise<Response> {
  const expected = webhookToken();
  const digest = async (value: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  if (!expected || !bearer || bearer.length > 256) return answer(401, { error: "Unauthorized" });
  const [sent, saved] = await Promise.all([digest(bearer), digest(expected)]);
  if (sent.reduce((bits, value, i) => bits | (value ^ saved[i]!), 0) !== 0)
    return answer(401, { error: "Unauthorized" });
  if (typeof householdId !== "string" || !/^hh_[A-Za-z0-9_-]{1,80}$/.test(householdId))
    return answer(400, { error: "Choose a linked profile" });
  const { data: link, error: lookupError } = await admin.from("odp_profile_links").select(LINK_COLUMNS)
    .eq("household_id", householdId).maybeSingle();
  if (lookupError) throw lookupError;
  if (!link?.author_user_id || !link.did) return answer(404, { error: "No managed portable profile" });
  const { data: managed, error } = await admin.from("odp_managed_accounts").select(MANAGED_COLUMNS)
    .eq("user_id", link.author_user_id).eq("did", link.did).maybeSingle();
  if (error) throw error;
  if (!managed) return answer(404, { error: "No managed portable profile" });
  return await withHome(homeById(homeConfig(), managed.home).endpoints, async () => {
    const credentials = await decrypt(managed.encrypted_secret);
    const session = await xrpc("com.atproto.server.createSession", { identifier: link.did, password: credentials.password });
    if (session.did !== link.did || typeof session.accessJwt !== "string") throw new Error("PDS session identity mismatch");
    await migrateManagedLink(admin, householdId, link.author_user_id, link.did, session.accessJwt);
    return answer(200, { ok: true, spaceUri: ownerSpaceUri(link.did) });
  });
}

async function retireProfileSharing(admin: SupabaseClient, managed: Managed, link: OwnerLink | null,
  did: string, accessJwt: string, bearer: string, clear: boolean): Promise<boolean> {
  const claimed = await claimOwnerLease(admin, managed.user_id);
  if (!claimed) return false;
  try {
    if (link?.space_uri) {
      const sharing = { mode: "cherishly-only" as const, appIds: [ownAppId()] };
      await writeSharing(admin, managed, did, accessJwt, bearer, sharing, canonicalPolicy());
    }
    if (clear) {
      await pdsJson("com.atproto.space.clearRecords", accessJwt, {}, { space: ownerSpaceUri(did), repo: did })
        .catch((error: unknown) => {
          if (!(error instanceof SpaceRequestError && ["SpaceNotFound", "RepoNotFound"].includes(error.code))) throw error;
        });
      await xrpc("com.atproto.space.clearRecords", { space: currentHome().sharedSpace, repo: did }, accessJwt);
      await accountRequest("/v1/withdraw", bearer, { delegationToken: await sharedDelegation(accessJwt) });
    } else {
      // Remove the native source while this claim still excludes new sharing changes.
      // This leaves the owner's AT identity and any other clients' listing records alone.
      await removeOwnedProfileSource(did, accessJwt);
    }
    if (link?.space_uri) {
      const removed = await admin.rpc("inactivate_odp_profile", { p_household_id: link.household_id });
      if (removed.error) throw removed.error;
    }
    return true;
  } finally {
    const released = await admin.rpc("finish_odp_owner_migration", { p_user_id: managed.user_id, p_claimed: claimed });
    if (released.error) console.error("Could not release the profile retirement claim", released.error);
  }
}

async function changeAssistantInterests(
  admin: SupabaseClient,
  input: Input,
  answer: (status: number, value: unknown) => Response,
): Promise<Response> {
  if (typeof input.key !== "string" || !input.key || input.key.length > 200)
    return answer(401, { code: "bad_key", error: "An assistant key is required." });
  const { data, error } = await admin.rpc("prepare_assistant_tag_write", {
    p_key: input.key, p_profile_id: input.profileId ?? null, p_people: input.people ?? null,
  });
  if (error) return answer(400, { code: error.hint || "bad_tags", error: error.message });
  const plan = data as { user_id: string; did: string; profile_uri: string; changes: InterestChange[] };
  const space = ownerSpaceUri(plan.did);
  const record = { space, repo: plan.did, collection: "com.opendatingprotocol.profile", rkey: "self" };
  if (plan.profile_uri !== `${space}/${plan.did}/${record.collection}/self`)
    return answer(409, { code: "portable_edit_required", error: "Open this profile in Cherishly to reconnect it before editing." });
  const { data: managed, error: lookupError } = await admin.from("odp_managed_accounts")
    .select("did,handle,encrypted_secret,home").eq("user_id", plan.user_id).eq("did", plan.did).maybeSingle();
  if (lookupError) throw lookupError;
  if (!managed || !managed.encrypted_secret)
    return answer(409, { code: "portable_edit_required", error: "Edit this portable profile in Cherishly first." });
  return await withHome(homeById(homeConfig(), managed.home).endpoints, () =>
    editInterests(admin, plan, managed, record, answer));
}

async function editInterests(admin: SupabaseClient,
  plan: { user_id: string; did: string; profile_uri: string; changes: InterestChange[] },
  managed: { handle: string; encrypted_secret: string }, record: Record<string, string>,
  answer: (status: number, value: unknown) => Response): Promise<Response> {
  const credentials = await decrypt(managed.encrypted_secret);
  const session = await xrpc("com.atproto.server.createSession", { identifier: plan.did, password: credentials.password });
  if (session.did !== plan.did || typeof session.accessJwt !== "string") throw new Error("PDS session identity mismatch");
  if (!(await getSpacePolicy(plan.did, session.accessJwt)).allowedApps.includes(currentHome().clientId))
    return answer(403, { code: "portable_edit_required", error: "This profile's Space does not allow Cherishly." });
  const read = async () => {
    const response = await fetch(`${currentHome().pdsUrl}/xrpc/com.atproto.space.getRecord?${new URLSearchParams(record)}`, {
      headers: { authorization: `Bearer ${session.accessJwt}` },
      redirect: "error", signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`Portable profile read failed (${response.status})`);
    return (await response.json() as { value: Record<string, unknown> }).value;
  };
  const current = await read();
  const patch = patchProfileInterests(current, plan.changes);
  if (!patch)
    return answer(409, { code: "profile_changed", error: "This portable profile has changed. Open it in Cherishly to refresh it before retrying." });
  if (patch.changed) {
    await xrpc("com.atproto.space.putRecord", { ...record, record: patch.profile, validate: false }, session.accessJwt);
    if (!patchProfileInterests(await read(), patch.changes.map((change) => ({ ...change, previous: change.interests }))))
      return answer(409, { code: "profile_changed", error: "The portable profile changed while saving. Open it in Cherishly to check your changes." });
  }
  const projection = await admin.rpc("project_assistant_tag_write", {
    p_did: plan.did, p_user_id: plan.user_id, p_changes: patch.changes,
  });
  if (projection.error)
    return answer(503, { code: "space_partial", error: "The portable interests were saved. Try again to refresh the profile on Cherishly." });
  return answer(200, { ok: true });
}

export async function handle(request: Request): Promise<Response> {
  const again = request.clone();
  const first = await handleOnce(request);
  // A takeover moved the member to another home while this request ran: it is run once more there.
  if (first.status === 409 && (await first.clone().json().catch(() => ({})) as { code?: string }).code === "home_changed")
    return await handleOnce(again);
  return first;
}

async function handleOnce(request: Request): Promise<Response> {
  const stagingOrigin = Deno.env.get("ODP_MANAGED_STAGING_ORIGIN");
  const permittedStagingOrigin = stagingOrigin && /^https:\/\/[a-z0-9.-]+(?::\d+)?$/.test(stagingOrigin) ? stagingOrigin : null;
  const origin = request.headers.get("origin");
  const allowedOrigin = origin && permittedStagingOrigin && origin === permittedStagingOrigin
    ? origin : acceptedOrigin(origin) ?? PRODUCTION_ORIGIN;
  const headers = { ...cors, "access-control-allow-origin": allowedOrigin };
  const answer = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return answer(405, { error: "Method not allowed" });
  try {
    const bearer = request.headers.get("authorization")?.replace(/^Bearer /i, "") ?? "";
    const url = Deno.env.get("SUPABASE_URL");
    const publishable = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}") as Record<string, string>;
    const secret = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}") as Record<string, string>;
    const publicKey = publishable.default ?? Deno.env.get("SUPABASE_ANON_KEY");
    const adminKey = secret.default ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !publicKey || !adminKey) throw new Error("Supabase function keys are unavailable");
    const auth = createClient(url, publicKey, { auth: { persistSession: false } });
    const admin = createClient(url, adminKey, { auth: { persistSession: false } });
    const input = await request.json().catch(() => ({})) as Input;
    if (input.operation === "migrate-owner") return await operatorMigration(admin, bearer, input.householdId, answer);
    if (input.operation === "assistant-interests") return await changeAssistantInterests(admin, input, answer);
    if (input.operation === "assistant-intimate-settings" || input.operation === "assistant-save-intimate-settings" ||
        input.operation === "assistant-intimate-view") {
      if (typeof input.key !== "string" || !input.key || input.key.length > 200)
        return answer(401, { code: "bad_key", error: "An assistant key is required." });
      const view = input.operation === "assistant-intimate-view";
      const { data: userId, error } = await admin.rpc("intimate_space_assistant_user", { p_key: input.key, p_needs_browse: view });
      if (error || typeof userId !== "string") return answer(403, { code: "not_permitted", error: "This assistant cannot manage intimate tags." });
      try {
        const config = homeConfig();
        const row = await loadManagedAccount(admin, userId);
        return await withHome((row ? homeById(config, row.home) : config.primary).endpoints, async () => {
          const open = intimateOwnerSession(admin, { id: userId });
          if (view) return answer(200, await viewIntimateTags(admin, userId, open, input.personIds));
          const result = await ownerIntimateSettings(admin, userId, open, input.operation === "assistant-save-intimate-settings", input.settings, false);
          if (input.operation === "assistant-save-intimate-settings") await sealIntimateCopy(config, row, (result as { settings?: unknown }).settings ?? null);
          return answer(200, result);
        });
      } catch (error) { return intimateResponseError(error, answer); }
    }
    const { data: userData, error: authError } = await auth.auth.getUser(bearer);
    const user = userData.user;
    if (authError || !user || !user.email_confirmed_at) return answer(401, { error: "Cherishly sign-in required" });
    const { data: account, error: accountError } = await admin.from("accounts")
      .select("person_id, age, adult_confirmed_at, consent_at").eq("user_id", user.id).single();
    if (accountError || !account || account.age < 18 || !account.adult_confirmed_at || !account.consent_at)
      return answer(403, { error: "An adult Cherishly account is required" });
    const config = homeConfig();
    const ownRow = await loadManagedAccount(admin, user.id);
    // Everything below talks to the member's own home, which is the one their account was created on.
    return await withHome((ownRow ? homeById(config, ownRow.home) : config.primary).endpoints, async () => {
    if (["intimate-settings", "save-intimate-settings", "intimate-view", "intimate-retire"].includes(input.operation ?? "")) {
      const open = intimateOwnerSession(admin, user, bearer);
      try {
        if (input.operation === "intimate-view") return answer(200, await viewIntimateTags(admin, user.id, open, input.personIds));
        if (input.operation === "intimate-retire") {
          await retireIntimateSettings(admin, user.id, open);
          await sealIntimateCopy(config, ownRow, null);
          return answer(200, { ok: true });
        }
        const result = await ownerIntimateSettings(admin, user.id, open,
          input.operation === "save-intimate-settings", input.settings, true);
        if (input.operation === "save-intimate-settings") await sealIntimateCopy(config, ownRow, (result as { settings?: unknown }).settings ?? null);
        return answer(200, result);
      } catch (error) { return intimateResponseError(error, answer); }
    }
    const operations = ["session", "owner-session", "status", "export", "home-settings", "set-backup", "retire", "retire-sharing", "profile-sharing", "set-profile-sharing"];
    if (identityBridge()) operations.push("adopt-projected-profile");
    if (!operations.includes(input.operation ?? ""))
      return answer(400, { error: "Unknown operation" });
    if (input.operation === "adopt-projected-profile") return await adoptProjectedProfile(admin, user.id, ownRow, answer);
    if (input.operation === "status") {
      const { data: own, error: ownError } = await admin.from("odp_managed_accounts")
        .select("did").eq("user_id", user.id).maybeSingle();
      if (ownError) throw ownError;
      return answer(200, { managed: Boolean(own?.did), did: own?.did ?? null });
    }
    if (input.operation === "home-settings" || input.operation === "set-backup") {
      const own = ownRow;
      if (input.operation === "home-settings") return answer(200, await homeSettingsView(config, own));
      if (!own) return answer(409, { error: "Your profile is not created yet." });
      const session = await activateManagedIdentity(admin, user, bearer, own);
      return await changeBackup(admin, config, session.managed, session.credentials, session.token, input, answer);
    }

    const { data: person, error: personError } = await admin.from("people")
      .select("household_id").eq("id", account.person_id).maybeSingle();
    if (personError) throw personError;
    let link: OwnerLink | null = null;
    if (person?.household_id) {
      const { data: linked, error: linkError } = await admin.from("odp_profile_links")
        .select(LINK_COLUMNS).eq("household_id", person.household_id).maybeSingle();
      if (linkError) throw linkError;
      link = linked as OwnerLink | null;
      const { data: existingManaged, error: managedError } = await admin.from("odp_managed_accounts")
        .select("did").eq("user_id", user.id).maybeSingle();
      if (managedError) throw managedError;
      if (linked?.did && linked.did !== existingManaged?.did)
        return answer(409, { error: "This profile already has a portable identity" });
    }

    const current = ownRow;
    if (input.operation === "retire") {
      if (link && link.author_user_id !== user.id) return answer(403, { error: "Only the profile owner can retire it" });
      try { await retireIntimateSettings(admin, user.id, intimateOwnerSession(admin, user)); }
      catch (error) { return intimateResponseError(error, answer); }
    }
    if (!current && input.operation === "retire") return answer(200, { ok: true, did: null });
    if (!current && input.operation === "retire-sharing") return answer(409, { error: "This profile is not managed by Cherishly" });
    if (!current && input.operation === "export") return answer(404, { error: "No portable account to export" });
    if (!current && !user.email) return answer(403, { error: "Confirm your Cherishly email before creating a profile" });
    const { managed, credentials, did, token: accessJwt } = await activateManagedIdentity(admin, user, bearer, current);
    if (input.operation === "export") return answer(200, {
      did, handle: managed.handle, password: credentials.password,
      recoveryKey: credentials.recoveryKey, recoveryDid: credentials.recoveryDid,
    });
    const spaceUri = ownerSpaceUri(did);
    // Keep older browser versions working during deployment. Once moved, only the new client
    // may obtain a session from this app. This operation never starts a migration.
    if (input.operation === "session") {
      if (link?.space_uri) return answer(409, { error: "Reload Cherishly to open your profile in its own Space." });
      await admitMember(bearer, accessJwt);
      return answer(200, { ok: true, did, accessJwt });
    }
    if (input.operation === "retire" || input.operation === "retire-sharing") {
      if (link && link.author_user_id !== user.id) return answer(403, { error: "Only the profile owner can retire it" });
      // The backup copy goes with the profile (account deletion, or the profile being retired).
      await removeAllCopies(admin, config, managed, credentials, did, accessJwt);
      const retired = await retireProfileSharing(admin, managed, link, did, accessJwt, bearer, input.operation === "retire");
      if (!retired) return answer(409, { error: "Your profile sharing is updating. Try again in a moment." });
      return answer(200, { ok: true, did });
    }
    if (link) await moveExistingOwner(admin, link, did, user.id, accessJwt);
    const native = await ensureOwnerSpace(did, accessJwt);
    if (!link && !sameApps(withoutStandby(native.allowedApps), [currentHome().clientId]))
      return answer(409, { error: "A new profile must use a Space that only Cherishly can read." });
    await admitMember(bearer, accessJwt);
    // Sign-up, or switching the backup on: the copy starts here, once the member's Space exists.
    await ensureBackup(admin, config, managed, credentials, did, accessJwt);
    const sharingSettings = input.operation === "profile-sharing" || input.operation === "set-profile-sharing";
    if (sharingSettings || managed.sharing_mode === "all" || managed.directory_pending) {
      if (input.operation === "set-profile-sharing" && !link)
        return answer(409, { error: "Publish the profile before sharing it with other apps." });
      const result = await updateSharing(admin, managed, did, accessJwt, bearer, input, Boolean(link));
      if ("busy" in result) return answer(409, { error: "Your profile sharing is updating. Try again in a moment." });
      if ("invalid" in result) return answer(400, { error: "Choose the connected apps you want to use." });
      if ("notPublished" in result) return answer(409, { error: "Publish the profile before sharing it with other apps." });
      if (sharingSettings) return answer(200, { ok: true, ...result });
    }
    if (!native.allowedApps.includes(currentHome().clientId)) return answer(409, { error: "This Space does not allow Cherishly." });
    return answer(200, { ok: true, did, accessJwt, spaceUri, pdsUrl: currentHome().pdsUrl });
    });
  } catch (error) {
    if (error instanceof HomeChanged) return answer(409, { code: "home_changed", error: "Your profile moved to another home. Try again." });
    if (error instanceof ManagedIdentityBusy || error instanceof AccountBusy) return answer(409, { code: "try_again", error: "Your profile is being prepared. Try again." });
    console.error("Managed profile session failed", error);
    return answer(503, { error: "Your profile could not be prepared. Try again." });
  }
}

if (import.meta.main) Deno.serve(handle);
