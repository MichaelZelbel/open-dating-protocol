import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { P256Keypair } from "@atproto/crypto";
import { ODP_BIND_ORIGIN } from "../odp-bind/security.ts";
import { acceptedOrigin, ownOrigin } from "../_shared/origins.ts";
import { MANAGED_JSON_BYTES, readJsonObject } from "../_shared/request-json.ts";
import { patchProfileInterests, type InterestChange } from "./assistant-interests.ts";
import { matchesListingTarget,
  canonicalPolicy, connectedApps, currentHome, ensureOwnerSpace,
  getSpacePolicy, ownAppId, ownerSpaceUri, pdsJson, PROFILE_COLLECTION, selectApps, setSpacePolicy, withHome,
  SpaceRequestError, type App, type NativePolicy, type Sharing,
} from "../_shared/owner-spaces.ts";
import { LINK_COLUMNS, migrateManagedLink, moveExistingOwner, ownRecord, removeOwnedProfileSource, type OwnerLink } from "./migrate-owner.ts";
import { homeById, homeConfig, type Home, type HomeConfig } from "../_shared/homes.ts";
import { appName, setting, webhookToken } from "../_shared/settings.ts";
import { HomeBusy, homeFetch } from "../_shared/home-fetch.ts";
import { HomeRefusal, leaveOwnAccount, OwnAccount, ownAccountOf, ownPasswordChosen } from "../_shared/own-account.ts";
import {
  backupStatus, dropSealedIntimate, enrollBackup, finishTakeover, sealIntimate, takenOver, withdrawBackup,
  type BackupContext, type BackupHome, type StandbyState,
} from "./backup-adapter.ts";
import { isStandbyClient, recoveryKeypair } from "./standby.ts";
import { answerCopyChats, forgetCopySession, TryLater, type ChatCopyDeps } from "./chat-copies.ts";
import {
  allowedApps, backOnSharingList, deleteChatSpace, emailAtHome, emptyProfileSpace, emptySharedSpace, endHomeSession,
  forgetHomeEmail, holdCopies, leaveSharingList, leavingOf, NotYet, otherApps, passOnHomeEmail,
} from "./leave.ts";
import { answerAccountCall, CALL_HEADER, HANDLE_HEADER, newHandle } from "./account-call.ts";
import { b64url, derivedKey, fromB64url } from "./derived-key.ts";
import { keepBackupEmail, keepsEmail, memberEmail, noteBackupEmail } from "./backup-email.ts";
import { plcDirectory } from "../_shared/lab.ts";
import { EXPORT_LIMIT, RECENT_SIGN_IN, sessionIdOf, signedInRecently } from "./recovery-export.ts";
import { IntimateRequestError, intimateSpacesOf, ownerIntimateSettings, retireIntimateSettings, viewIntimateTags } from "./intimate-settings.ts";
import { changeAsked, changeInDatabase, changeRecord, hideRecord, type Records } from "./assistant-change.ts";
import {
  AssistantRefusal,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_VIDEO_BYTES,
  MAX_VIDEOS,
  backupZip,
  mediaView,
  move,
  newTid,
  portableRecords,
  readSource,
  requireSquare,
  videoDurationMs,
  writeMedia,
  type Value,
} from "./assistant-home.ts";

const cors = {
  "access-control-allow-headers": `authorization, apikey, content-type, x-client-info, ${HANDLE_HEADER}, ${CALL_HEADER}`,
  "access-control-allow-methods": "GET, POST, OPTIONS",
  // every picture of a gallery is a call of its own: the browser asks once an hour, not before each
  "access-control-max-age": "3600",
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
  own_password_at?: string | null;
};
const MANAGED_COLUMNS = "user_id,did,handle,encrypted_secret,sharing_mode,sharing_app_ids,sharing_client_ids,directory_pending,home,backup_home,backup_enabled,backup_enrolled_at,own_password_at";
type Input = { operation?: string; profileId?: string; householdId?: unknown; personId?: unknown; people?: unknown; key?: unknown;
  mode?: unknown; appIds?: unknown; settings?: unknown; personIds?: unknown;
  enabled?: unknown; backupHome?: unknown; args?: Record<string, unknown>; clearedOwnDid?: unknown; handle?: unknown };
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
  const response = await homeFetch(`${currentHome().pdsUrl}/xrpc/${path}`, {
    method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(10000),
  });
  const value = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new HomeRefusal(response.status, typeof value.error === "string" ? value.error : "", path);
  return value;
}

/** The home's admission service refused because it is still working on this member's earlier request. */
class AccountBusy extends Error {}
/** Any other refusal of that service; `reason` is its own word for it. */
class AdmissionRefused extends Error {
  constructor(public status: number, public reason: string, path: string) { super(`Space admission ${path} failed (${status})`); }
}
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
    throw new AdmissionRefused(response.status, String(value.error ?? ""), path);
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

async function createAccount(account: Record<string, unknown>): Promise<void> {
  const response = await homeFetch(`${currentHome().pdsUrl}/xrpc/com.atproto.server.createAccount`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(account),
    redirect: "error", signal: AbortSignal.timeout(10000),
  });
  const value = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (response.ok) return;
  // The home has no code of its own for this, only the sentence.
  if (response.status === 400 && /^email already taken/i.test(String(value.message ?? ""))) throw new AddressTaken("");
  throw new HomeRefusal(response.status, typeof value.error === "string" ? value.error : "", "com.atproto.server.createAccount");
}

async function loadManagedAccount(admin: SupabaseClient, userId: string): Promise<Managed | null> {
  const { data, error } = await admin.from("odp_managed_accounts")
    .select(MANAGED_COLUMNS).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return data;
}

class ManagedIdentityBusy extends Error {}
/** The home has an account with this member's address already: they left once, and want a new one. */
class AddressTaken extends Error {
  constructor(home: string) {
    super(`There is already an account with your email address at ${home}. To go on with it, choose "I already have a dating profile from another app".`);
  }
}
/** The standby took the account over and Cherishly has recorded the new home: run the request again. */
class HomeChanged extends Error {}

async function activateManagedIdentity(admin: SupabaseClient, user: ManagedUser, bearer: string, current: Managed | null) {
  // A member who connected their own dating account never gets one from Cherishly, and a password its
  // owner replaced is never tried again (issue #331).
  await leaveOwnAccount(admin, user.id, current);
  const config = homeConfig();
  // A new account gets the configured primary home and default backup; an existing one keeps
  // the home it was created on (never replaced, so its DID stays valid).
  const home = current ? homeById(config, current.home) : config.primary;
  return await withHome(home.endpoints, () => activateInHome(admin, user, bearer, current, config, home));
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
      // The member connected their own account while this request ran: the database refuses a second one.
      if (inserted.error.hint === "own_account") throw new OwnAccount("own_account", null);
      throw inserted.error;
    }
    managed = inserted.data;
  }
  if (!managed.did && managed.handle !== handle && managed.handle !== earlierHandle) throw new Error("Managed identity handle mismatch");
  const credentials = await decrypt(managed.encrypted_secret);
  let session: Record<string, unknown> | null = null;
  if (!managed.did) {
    // Prove possession when account creation succeeded before the database update completed.
    session = await xrpc("com.atproto.server.createSession", { identifier: managed.did ?? managed.handle, password: credentials.password })
      .catch((error: unknown) => {
        // A busy home says nothing about the account: the next attempt finds it.
        if (error instanceof HomeBusy) throw error;
        return null;
      });
    if (!session) {
      const invite = await accountRequest("/v1/invites", bearer, {});
      if (invite.pdsUrl !== home.pdsUrl || typeof invite.inviteCode !== "string") throw new Error("Unexpected account host");
      await createAccount({
        handle: managed.handle, email: user.email, password: credentials.password,
        inviteCode: invite.inviteCode, recoveryKey: credentials.recoveryDid,
      }).catch(async (error: unknown) => {
        if (!(error instanceof AddressTaken)) throw error;
        // nothing was made: the member may connect the account they have
        const dropped = await admin.from("odp_managed_accounts").delete().eq("user_id", user.id).is("did", null);
        if (dropped.error) throw dropped.error;
        throw new AddressTaken(home.name);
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
    if (await ownPasswordChosen(admin, { ...managed, did: managed.did }, home.pdsUrl, error)) throw new OwnAccount("own_password", managed.did);
    throw error;
  }
  if (!managed.did || session.did !== managed.did || typeof session.accessJwt !== "string") throw new Error("PDS session identity mismatch");
  await finishPendingTakeover(admin, config, managed, credentials, managed.did, session.accessJwt);
  return { managed, credentials, did: managed.did, token: session.accessJwt,
    refresh: typeof session.refreshJwt === "string" ? session.refreshJwt : "",
    email: typeof session.email === "string" ? session.email : "", emailConfirmed: session.emailConfirmed === true };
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

/** What the writer of chat copies (chat-copies.ts) needs of the managed accounts here. */
function chatCopyDeps(admin: SupabaseClient): ChatCopyDeps<Managed> {
  const config = homeConfig();
  return {
    load: (userId) => loadManagedAccount(admin, userId),
    home: (managed) => homeById(config, managed.home),
    signIn: async (managed) => {
      try { return await activateManagedIdentity(admin, { id: managed.user_id }, "", managed); }
      catch (error) {
        if (error instanceof HomeChanged) throw new TryLater();
        // The account is marked now (own_password_at): from here on its owner's browser writes the copies.
        if (error instanceof OwnAccount) throw Object.assign(error, { status: 401 });
        throw error;
      }
    },
    reader: (managed) => {
      const backup = managed.backup_enrolled_at ? chosenBackup(config, managed) : null;
      return backup && standbyClientOf(backup);
    },
    alone: (userId, run) => withOwnerLease(admin, userId, run),
  };
}

/** One request at a time works on a member's identity entry and Space policy (the sharing code's lease). */
async function withOwnerLease<T>(admin: SupabaseClient, userId: string, run: () => Promise<T>): Promise<T | null> {
  const claim = await admin.rpc("claim_odp_owner_migration", { p_user_id: userId });
  if (claim.error) throw claim.error;
  if (!claim.data) return null;
  try { return await run(); }
  finally {
    const released = await admin.rpc("finish_odp_owner_migration", { p_user_id: userId, p_claimed: claim.data });
    if (released.error) console.error("Could not release the backup lease", released.error);
  }
}

/** Pauses between tries for a lease that another request holds for a moment (tests shorten them). */
export const profileLease = { delaysMs: [250, 500, 1000, 1500, 2000, 3000] };
const PROFILE_BUSY = "Your profile is updating. Try again in a moment.";

/**
 * The same lease, waited for: a page that asks two things at once, or a refresh that runs by itself, is no
 * reason to refuse what a member asked for. Null when it stays taken; nothing was changed then.
 *
 * Every change of the member's profile record goes through here: the home has no way to refuse a write
 * that is based on an older record, so two changes at the same time would lose one. `run` must read the
 * record itself.
 */
async function whenAlone<T>(admin: SupabaseClient, userId: string, run: () => Promise<T>): Promise<T | null> {
  for (const wait of [...profileLease.delaysMs, null]) {
    const done = await withOwnerLease(admin, userId, async () => ({ value: await run() }));
    if (done) return done.value;
    if (wait !== null) await new Promise((resolve) => setTimeout(resolve, wait * (0.5 + Math.random())));
  }
  return null;
}

/**
 * Another request may have changed the account, its keys or its backup copies before this one got the lease:
 * whoever works with those reads them anew first. Both objects are brought up to date in place.
 */
async function readAnew(admin: SupabaseClient, managed: Managed, credentials: Secret): Promise<void> {
  const latest = await loadManagedAccount(admin, managed.user_id);
  if (!latest || latest.did !== managed.did || latest.home !== managed.home) throw new HomeChanged();
  const secret = await decrypt(latest.encrypted_secret);
  Object.assign(managed, latest);
  for (const name of Object.keys(credentials) as (keyof Secret)[]) delete credentials[name];
  Object.assign(credentials, secret);
}

/** Makes the copy at `backup`, which also gets the member's address for a sign-in there after a takeover. */
async function enrollWithEmail(admin: SupabaseClient, managed: Managed, ctx: BackupContext, backup: Home, replace?: Home) {
  ctx.email = await memberEmail(admin, managed.user_id);
  const status = await enrollBackup(ctx, toBackupHome(backup), replace && toBackupHome(replace));
  if (ctx.email) await noteBackupEmail(admin, managed.user_id, backup.id, ctx.email, keepsEmail(status));
}

/** Starts the copy when one is wanted and none exists yet. Never blocks the member, and never hammers a sick standby. */
async function ensureBackup(admin: SupabaseClient, config: HomeConfig, managed: Managed, credentials: Secret, did: string, token: string) {
  const backup = chosenBackup(config, managed);
  if (!backup) return;
  if (managed.backup_enrolled_at) return await keepBackupEmail(admin, managed.user_id, did, toBackupHome(backup));
  if (credentials.standbyRetryAt && credentials.standbyRetryAt > Date.now()) return;
  try {
    await withOwnerLease(admin, managed.user_id, async () => {
      await readAnew(admin, managed, credentials);
      if (managed.backup_enrolled_at || chosenBackup(config, managed)?.id !== backup.id) return;
      // Nor for a profile that was hidden or left meanwhile: its copy has just been deleted.
      const link = await admin.from("odp_profile_links").select("active").eq("author_user_id", managed.user_id).eq("did", did)
        .order("active", { ascending: false }).limit(1).maybeSingle();
      if (link.error) throw link.error;
      if (link.data?.active === false) return;
      const ctx = await backupContext(admin, managed, credentials, did, token);
      try {
        await enrollWithEmail(admin, managed, ctx, backup);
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
 * The copies of an account are removed with the profile: every standby it was ever enrolled with. With
 * `strict` (somebody leaves or deletes everything) a copy that could not be removed stops them, so that
 * nobody is told it is gone; asked again, the rest is removed. Otherwise it is logged: the standby's key
 * and read access are removed first. A home that is no longer configured can never be asked again.
 */
async function removeAllCopies(admin: SupabaseClient, config: HomeConfig, managed: Managed, credentials: Secret, did: string, token: string,
  strict = false) {
  const slots = Object.keys(credentials.standby ?? {});
  if (!slots.length) return;
  const ctx = await backupContext(admin, managed, credentials, did, token);
  let left = false;
  for (const id of slots) {
    const home = config.homes.find((item) => item.id === id);
    if (!home) { console.error(`A backup copy at ${id} could not be removed: that home is no longer configured`); continue; }
    try { await withdrawBackup(ctx, toBackupHome(home)); }
    catch (error) {
      left = true;
      console.error(`The backup copy at ${id} could not be removed${strict ? "" : "; it must be removed by hand"}`, error);
    }
  }
  if (left && strict) throw new NotYet("backup_left", "The backup copy of your profile and chats could not be deleted yet. Try again in a few minutes.");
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
  const chosen = typeof input.backupHome === "string" ? input.backupHome : null;
  if (input.backupHome !== undefined && !backupOptions(config, managed).some((home) => home.id === chosen))
    return answer(400, { error: "Choose one of the available backup places." });
  const did = managed.did;
  if (!did) return answer(409, { error: "Your profile is not created yet." });
  const result = await whenAlone(admin, managed.user_id, async () => {
  await readAnew(admin, managed, credentials);
  const enabled = typeof input.enabled === "boolean" ? input.enabled : managed.backup_enabled !== false;
  const options = backupOptions(config, managed);
  const wanted = chosen ?? managed.backup_home ?? config.defaultBackup?.id ?? null;
  const previous = chosenBackup(config, managed);
  // The stored choice may name a home that is no longer offered; fall back to an offered one.
  const next = enabled ? options.find((home) => home.id === wanted) ?? options[0] ?? null : null;
  if (enabled && !next) return "no place" as const;
  const backupHome = next?.id ?? wanted;
  const changed = previous?.id !== next?.id;
  const ctx = await backupContext(admin, managed, credentials, did, token);
  // Switching to another home: the new copy is made first and takes the old one's place; switching off
  // removes the copy. Either way the old copy is deleted, with the standby's signed receipt checked.
  if (next && (changed || !managed.backup_enrolled_at)) {
    await enrollWithEmail(admin, managed, ctx, next, previous && previous.id !== next.id ? previous : undefined);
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
  if (result === "no place") return answer(409, { error: "No backup place is available right now." });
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

/** Intimate tags of an account the server cannot open: only Cherishly's server writes them today. */
const INTIMATE_OF_OWN_ACCOUNT = "Intimate tags cannot be changed for a dating account of your own yet.";

/** `asking`: the app only wants to know the settings, which it does with every page. For an account of
 * the member's own "there are none here" is a plain answer to that, not a refusal. */
function intimateResponseError(error: unknown, answer: (status: number, value: unknown) => Response, asking = false) {
  if (error instanceof OwnAccount)
    return answer(asking ? 200 : 409, { ...(asking ? { ok: false } : {}), code: error.code, error: INTIMATE_OF_OWN_ACCOUNT });
  if (error instanceof NotYet) return answer(409, { code: error.code, error: error.message });
  if (error instanceof IntimateRequestError || error instanceof HomeBusy) return answer(error.status, { code: error.code, error: error.message });
  if (error instanceof HomeChanged) return answer(409, { code: "home_changed", error: "Your profile moved to another home. Try again." });
  if (error instanceof ManagedIdentityBusy || error instanceof AccountBusy)
    return answer(409, { code: "try_again", error: "Your Space is being prepared. Try again in a moment." });
  console.error("An intimate Space request could not be completed");
  return answer(503, { code: "space_partial", error: "Your intimate Space could not be updated. Try again." });
}

function sameApps(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

const standbyClientOf = (home: Home) => `${home.endpoints.accounts}/v1/standby/client-metadata.json`;
/** The reader identities of the standby homes Cherishly is configured with, and no others. */
const isKnownStandby = (clientId: string) => homeConfig().homes.some((home) => clientId === standbyClientOf(home));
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

/** Null when the lease stays taken (SHARING_BUSY). */
async function updateSharing(admin: SupabaseClient, managed: Managed, did: string, accessJwt: string,
  bearer: string, input: Input, published: boolean) {
  return await whenAlone(admin, managed.user_id, async () => {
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
  });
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
  await leaveOwnAccount(admin, link.author_user_id, managed);
  return await withHome(homeById(homeConfig(), managed.home).endpoints, async () => {
    const credentials = await decrypt(managed.encrypted_secret);
    const session = await xrpc("com.atproto.server.createSession", { identifier: link.did, password: credentials.password });
    if (session.did !== link.did || typeof session.accessJwt !== "string") throw new Error("PDS session identity mismatch");
    await migrateManagedLink(admin, householdId, link.author_user_id, link.did, session.accessJwt);
    return answer(200, { ok: true, spaceUri: ownerSpaceUri(link.did) });
  });
}

/** Records what came of a recovery file ask (migration 0082). True when it was given and counts. */
async function finishRecoveryExport(admin: SupabaseClient, askId: number, given: boolean): Promise<boolean> {
  const { data, error } = await admin.rpc("finish_recovery_export", { p_ask_id: askId, p_given: given });
  if (error) {
    if (given) throw error;
    console.error("Could not log a failed recovery file ask", error);
  }
  return data === true;
}

/** True when no other joined member is left in the household. */
async function onlyJoinedMember(admin: SupabaseClient, householdId: string, personId: string): Promise<boolean> {
  const { data, error } = await admin.from("people").select("id")
    .eq("household_id", householdId).eq("joined", true).neq("id", personId).limit(1);
  if (error) throw error;
  return (data ?? []).length === 0;
}

/** Finish an accepted deletion using the caller's session, after the dating home is empty. */
async function finishDeleteEverything(admin: SupabaseClient, asPerson: SupabaseClient, householdId: string, personId: string,
  answer: (status: number, value: unknown) => Response): Promise<Response> {
  const { data: person, error } = await admin.from("people").select("household_id, joined").eq("id", personId).maybeSingle();
  if (error) throw error;
  if (!person?.joined || person.household_id !== householdId || !(await onlyJoinedMember(admin, householdId, personId)))
    return answer(409, { code: "profile_changed", error: "Your profile changed. Open your account and try again." });
  const { error: pictureError } = await asPerson.storage.from("pictures").remove([`${householdId}/picture.webp`]);
  if (pictureError) return answer(503, { code: "picture", error: "Your old picture could not be removed. Try again." });
  const { error: loginError } = await asPerson.rpc("delete_my_account");
  if (loginError) throw loginError;
  return answer(200, { ok: true });
}

/** Hides the profile: this app alone may read it, and the source of it goes, with its backup copies. The account and its chats stay. */
async function retireProfileSharing(admin: SupabaseClient, config: HomeConfig, session: OpenAccount, link: OwnerLink | null,
  bearer: string): Promise<boolean> {
  const { managed, credentials, did, token: accessJwt } = session;
  return await whenAlone(admin, managed.user_id, async () => {
    await readAnew(admin, managed, credentials);
    await removeAllCopies(admin, config, managed, credentials, did, accessJwt);
    if (link?.space_uri) {
      const sharing = { mode: "cherishly-only" as const, appIds: [ownAppId()] };
      await writeSharing(admin, managed, did, accessJwt, bearer, sharing, canonicalPolicy());
    }
    // Remove the native source while this claim still excludes new sharing changes.
    // This leaves the owner's AT identity and any other clients' listing records alone.
    await removeOwnedProfileSource(did, accessJwt, link?.listing_uri ?? null);
    if (link?.space_uri) await takeOffThisApp(admin, link, "empty");
    return true;
  }) === true;
}

/** Nobody sees the profile here any more. Before leaving it is only hidden: whoever stays after all has it whole. */
async function takeOffThisApp(admin: SupabaseClient, link: OwnerLink, how: "hide" | "empty") {
  const removed = await admin.rpc(how === "hide" ? "hide_odp_profile" : "inactivate_odp_profile", { p_household_id: link.household_id });
  if (removed.error) throw removed.error;
}

type OpenAccount = Awaited<ReturnType<typeof activateInHome>>;
const SHARING_BUSY = "Your profile sharing is updating. Try again in a moment.";

/** The member is no longer in the home's admission Space, nor in its list of profiles for other apps. */
async function withdrawMember(bearer: string, accessJwt: string): Promise<void> {
  try { await accountRequest("/v1/withdraw", bearer, { delegationToken: await sharedDelegation(accessJwt) }); }
  catch (error) {
    // done already, by an earlier try whose later step failed
    if (!(error instanceof AdmissionRefused && error.status === 409 && /not an active member/i.test(error.reason))) throw error;
  }
}

/** This app at every home it knows: a profile that moved to another home may still name the old one. */
const ourClientIds = (config: HomeConfig) => config.homes.map((home) => home.endpoints.clientId);

/**
 * "Delete everything" in an account Cherishly keeps: the backup copies, the profile and the chats. Every
 * step can be done again. The account itself, empty, stays at its home: only its owner could end it.
 */
async function emptyAccount(admin: SupabaseClient, config: HomeConfig, session: OpenAccount, link: OwnerLink | null, bearer: string) {
  const { managed, credentials, did, token } = session;
  const done = await whenAlone(admin, managed.user_id, async () => {
    await readAnew(admin, managed, credentials);
    await removeAllCopies(admin, config, managed, credentials, did, token, true);
    await emptyProfileSpace(did, token);
    await emptySharedSpace(did, token);
    await withdrawMember(bearer, token);
    if (link?.space_uri) await takeOffThisApp(admin, link, "empty");
    await deleteChatSpace(did, token);
    return true;
  });
  if (!done) throw new NotYet("try_again", SHARING_BUSY);
  await forgetHomeEmail(did, token);
  forgetCopySession(did);
  await endHomeSession(session.refresh);
}

/**
 * "Leave Cherishly" in an account Cherishly keeps: its profile and chats stay as they are, and Cherishly
 * goes off its sharing list. The home still knows the profile for the other apps on that list.
 */
async function leaveAccount(admin: SupabaseClient, config: HomeConfig, session: OpenAccount, link: OwnerLink, bearer: string) {
  const { managed, credentials, did, token } = session;
  const done = await whenAlone(admin, managed.user_id, async () => {
    await readAnew(admin, managed, credentials);
    await removeAllCopies(admin, config, managed, credentials, did, token, true);
    const others = await leaveSharingList(did, token, ourClientIds(config));
    if (!others.length) {
      await emptySharedSpace(did, token);
      await withdrawMember(bearer, token);
    }
    await takeOffThisApp(admin, link, "hide");
    return true;
  });
  if (!done) throw new NotYet("try_again", SHARING_BUSY);
  forgetCopySession(did);
  await endHomeSession(session.refresh);
}

/** The backup readers in an account of the member's own that Cherishly once named there. */
const readersOf = async (row: Managed | null): Promise<string[]> => row?.own_password_at
  ? Object.values((await decrypt(row.encrypted_secret)).standby ?? {}).flatMap((slot) => slot.clientId ? [slot.clientId] : []) : [];

/**
 * What Cherishly keeps for an account only its owner can open: the entry in Browse and the backup copies.
 * The member's browser does the rest. A copy that is still there (its home waits until the account names it
 * no longer) is told, not hidden: the browser then does not go on.
 */
async function forgetOwnAccount(admin: SupabaseClient, config: HomeConfig, row: Managed | null, link: OwnerLink | null,
  how: "hide" | "empty"): Promise<{ copyLeft: boolean }> {
  let copyLeft = false;
  if (row?.did) {
    try { await removeAllCopies(admin, config, row, await decrypt(row.encrypted_secret), row.did, "", true); }
    catch (error) {
      if (!(error instanceof NotYet)) throw error;
      copyLeft = true;
    }
  }
  if (link) await takeOffThisApp(admin, link, how);
  return { copyLeft };
}

/** "leave-look" says what the member reads before they decide; "leave" does it. */
async function answerLeaving(admin: SupabaseClient, config: HomeConfig, user: ManagedUser, bearer: string, row: Managed | null,
  own: OwnAccount | null, look: boolean, answer: (status: number, value: unknown) => Response): Promise<Response> {
  const state = await leavingOf(admin, user.id);
  if (look && (state.account === null || state.account === "someone_else")) return answer(200, { ok: true, ...state });
  if (!state.alone || state.account === null || state.account === "someone_else")
    return look ? answer(200, { ok: true, ...state }) : answer(409, { code: "no_own_account", error: "There is no account of your own that keeps your profile and chats." });
  const { data: linked, error: linkError } = await admin.from("odp_profile_links").select(LINK_COLUMNS).eq("author_user_id", user.id).maybeSingle();
  if (linkError) throw linkError;
  if (!linked) throw new Error("The profile link of the member could not be read");
  const link = linked as OwnerLink;
  const waits = () => new NotYet("copies_waiting", "Some of your messages are not in your account yet. Try again in a minute.");

  if (own) {
    if (look) return answer(200, { ok: true, ...state, did: own.did, home: row?.own_password_at ? homeById(config, row.home).name : null, ownSpaces: await intimateSpacesOf(admin, user.id), readers: await readersOf(row) });
    if (state.waiting) throw waits();
    const ownSpaces = await retireIntimateSettings(admin, user.id, null);
    return answer(200, { ok: true, did: own.did, own: own.code, ownSpaces, ...await forgetOwnAccount(admin, config, row, link, "hide") });
  }

  // Asked before anything is changed: afterwards nobody but the member can open the account.
  const session = await activateManagedIdentity(admin, user, bearer, row);
  const address = await emailAtHome(admin, user.id, session);
  const reason = "reason" in address ? address.reason : state.waiting ? "copies_waiting" : null;
  if (look) {
    const apps = (await allowedApps(session.did, session.token))?.apps ?? [];
    return answer(200, { ok: true, ...state, home: homeById(config, session.managed.home).name, email: "email" in address ? address.email : null,
      elsewhere: otherApps(apps, ourClientIds(config)).length > 0, reason });
  }
  if ("reason" in address) throw new NotYet(address.reason, "Your account's home has no email address of yours, so you could not get in afterwards.");
  if (state.waiting) throw waits();
  // a profile of the first months moves into the member's own account before it stays there alone
  await moveExistingOwner(admin, link, session.did, user.id, session.token);
  await retireIntimateSettings(admin, user.id, intimateOwnerSession(admin, user));
  await leaveAccount(admin, config, session, link, bearer);
  return answer(200, { ok: true, did: session.did });
}

/**
 * Somebody leaves a profile whose others stay, and Cherishly keeps its account under their login. It goes
 * on with one of the others, whose address the home gets now, so that the one who leaves can no longer ask
 * for a sign-in code. When none of the others can have it, nothing stays in it: the profile gets a new one.
 */
async function handOverAccount(admin: SupabaseClient, config: HomeConfig, user: ManagedUser, bearer: string, row: Managed | null) {
  const { data, error } = await admin.rpc("shared_account", { p_user: user.id });
  if (error) throw new Error("The account of the shared profile could not be read");
  const shared = data as { did: string; email: string | null } | null;
  if (!shared || !row) return;
  if (!shared.email) await holdCopies(admin, user.id);
  const session = await activateManagedIdentity(admin, user, bearer, row);
  if (session.did !== shared.did) throw new Error("The shared profile is in another account");
  if (!shared.email) await emptyAccount(admin, config, session, null, bearer);
  else if (session.email.toLowerCase() !== shared.email.toLowerCase()) await passOnHomeEmail(session.did, session.token, shared.email);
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
    return answer(409, { code: "portable_edit_required", error: `Open this profile in ${appName()} to reconnect it before editing.` });
  const { data: managed, error: lookupError } = await admin.from("odp_managed_accounts")
    .select("user_id,did,handle,encrypted_secret,home,own_password_at").eq("user_id", plan.user_id).eq("did", plan.did).maybeSingle();
  if (lookupError) throw lookupError;
  const own = await ownAccountOf(admin, plan.user_id, managed);
  if (own) return answer(409, { code: own.code, error: own.forAssistant });
  if (!managed || !managed.encrypted_secret)
    return answer(409, { code: "portable_edit_required", error: `Edit this portable profile in ${appName()} first.` });
  return await withHome(homeById(homeConfig(), managed.home).endpoints, () =>
    editInterests(admin, plan, managed, record, answer));
}

async function editInterests(admin: SupabaseClient,
  plan: { user_id: string; did: string; profile_uri: string; changes: InterestChange[] },
  managed: { user_id: string; did: string; handle: string; encrypted_secret: string }, record: Record<string, string>,
  answer: (status: number, value: unknown) => Response): Promise<Response> {
  const credentials = await decrypt(managed.encrypted_secret);
  let session: Record<string, unknown>;
  try { session = await xrpc("com.atproto.server.createSession", { identifier: plan.did, password: credentials.password }); }
  catch (error) {
    if (!(await ownPasswordChosen(admin, managed, currentHome().pdsUrl, error))) throw error;
    const own = new OwnAccount("own_password", plan.did);
    return answer(409, { code: own.code, error: own.forAssistant });
  }
  if (session.did !== plan.did || typeof session.accessJwt !== "string") throw new Error("PDS session identity mismatch");
  if (!(await getSpacePolicy(plan.did, session.accessJwt)).allowedApps.includes(currentHome().clientId))
    return answer(403, { code: "portable_edit_required", error: `This profile's Space does not allow ${appName()}.` });
  const read = async () => {
    const response = await homeFetch(`${currentHome().pdsUrl}/xrpc/com.atproto.space.getRecord?${new URLSearchParams(record)}`, {
      headers: { authorization: `Bearer ${session.accessJwt}` },
      redirect: "error", signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`Portable profile read failed (${response.status})`);
    return (await response.json() as { value: Record<string, unknown> }).value;
  };
  const accessJwt = session.accessJwt;
  const saved = await whenAlone(admin, plan.user_id, async () => {
    const patch = patchProfileInterests(await read(), plan.changes);
    if (!patch)
      return answer(409, { code: "profile_changed", error: `This portable profile has changed. Open it in ${appName()} to refresh it before retrying.` });
    if (patch.changed) {
      await xrpc("com.atproto.space.putRecord", { ...record, record: patch.profile, validate: false }, accessJwt);
      if (!patchProfileInterests(await read(), patch.changes.map((change) => ({ ...change, previous: change.interests }))))
        return answer(409, { code: "profile_changed", error: `The portable profile changed while saving. Open it in ${appName()} to check your changes.` });
    }
    return patch.changes;
  });
  if (saved === null) return answer(409, { code: "try_again", error: PROFILE_BUSY });
  if (saved instanceof Response) return saved;
  // The change is in the member's account now. The copy here follows with the next refresh at the latest.
  const projection = await admin.rpc("project_assistant_tag_write", {
    p_did: plan.did, p_user_id: plan.user_id, p_changes: saved,
  });
  if (projection.error) console.error("Browse follows the saved interests with the next refresh", projection.error);
  return answer(200, { ok: true });
}

type AssistantActor = {
  user_id: string;
  person_id: string;
  email: string;
  email_confirmed_at: string;
};
async function assistantInput<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof AssistantRefusal) throw error;
    throw new AssistantRefusal(
      400,
      "bad_input",
      error instanceof Error ? error.message : "That input could not be used.",
    );
  }
}

const assistantOperation = (raw: string) => raw.replace(/^assistant-/, "");

async function prepareAssistant(
  admin: SupabaseClient,
  keyValue: unknown,
  operation: string,
): Promise<AssistantActor> {
  if (typeof keyValue !== "string" || !keyValue || keyValue.length > 200)
    throw new AssistantRefusal(401, "bad_key", "An assistant key is required.");
  const { data, error } = await admin.rpc("prepare_assistant_home_operation", {
    p_key: keyValue,
    p_operation: operation,
  });
  if (error || !data?.user_id || !data?.person_id || !data?.email)
    throw new AssistantRefusal(
      403,
      error?.hint ?? "not_permitted",
      error?.message ?? "This assistant cannot manage the profile home.",
    );
  return data as AssistantActor;
}

async function finishAssistantAudit(
  admin: SupabaseClient,
  actor: AssistantActor,
  operation: string,
  outcome: "succeeded" | "refused" | "failed",
) {
  const { error } = await admin.rpc("finish_assistant_home_operation", {
    p_user_id: actor.user_id,
    p_person_id: actor.person_id,
    p_operation: operation,
    p_outcome: outcome,
  });
  if (error) console.error("Assistant profile-home audit could not be completed", error);
}

/** A normal Supabase session is minted without sending mail, held only in this worker, then revoked. */
export async function mintAssistantSession(
  auth: SupabaseClient,
  admin: SupabaseClient,
  actor: AssistantActor,
) {
  const generated = await admin.auth.admin.generateLink({ type: "magiclink", email: actor.email });
  const tokenHash = generated.data?.properties?.hashed_token;
  if (generated.error || !tokenHash) throw new Error("A scoped member session could not be minted");
  const verified = await auth.auth.verifyOtp({ type: "magiclink", token_hash: tokenHash });
  const accessToken = verified.data.session?.access_token;
  if (verified.error || !accessToken)
    throw new Error("The minted member session did not match the assistant key");
  if (verified.data.user?.id !== actor.user_id) {
    await admin.auth.admin.signOut(accessToken, "local");
    throw new Error("The minted member session did not match the assistant key");
  }
  return {
    accessToken,
    revoke: async () => {
      const { error } = await admin.auth.admin.signOut(accessToken, "local");
      if (error) console.error("A minted assistant session could not be revoked", error);
    },
  };
}

async function callBind(
  url: string,
  publicKey: string,
  bearer: string,
  body: Record<string, unknown>,
) {
  const response = await fetch(`${url}/functions/v1/odp-bind`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
      apikey: publicKey,
      "content-type": "application/json",
      origin: ODP_BIND_ORIGIN,
    },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  const value = (await response.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
    ok?: boolean;
  };
  if (!response.ok || !value.ok)
    throw new AssistantRefusal(
      response.status,
      value.code ?? "space_write",
      value.error ?? "The profile could not be linked to its home.",
    );
  return value;
}

async function uploadBlob(
  token: string,
  media: { mime: string; bytes: Uint8Array },
): Promise<Value> {
  const response = await homeFetch(`${currentHome().pdsUrl}/xrpc/com.atproto.repo.uploadBlob`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": media.mime },
    body: new Blob([media.bytes as BlobPart], { type: media.mime }),
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  const value = (await response.json().catch(() => ({}))) as { blob?: Value };
  if (!response.ok || !value.blob) throw new Error("The profile home refused the media upload");
  return value.blob;
}

function assistantProfile(state: Value, personId: string) {
  const households = Array.isArray(state.households) ? (state.households as Value[]) : [];
  const household = households.find(
    (item) =>
      Array.isArray(item.people) && (item.people as Value[]).some((person) => person.id === personId),
  );
  const listings = Array.isArray(state.listings) ? (state.listings as Value[]) : [];
  const listing = household && listings.find(
    (item) => item.household_id === household.id && item.status !== "retired" && !item.retired_at,
  );
  return { household, listing };
}

const homeShut = () =>
  new AssistantRefusal(
    409,
    "portable_edit_required",
    `This profile's home could not be opened. Open the profile in ${appName()} and try again.`,
  );

async function profileHomeUnavailable(
  admin: SupabaseClient,
  actor: AssistantActor,
  keyValue: string,
): Promise<never> {
  const { data, error } = await admin.rpc("assistant_view", { p_key: keyValue });
  if (error || data?.person_id !== actor.person_id || !data?.state)
    throw new Error("The profile account could not be read");
  if (assistantProfile(data.state as Value, actor.person_id).listing) throw homeShut();
  throw new AssistantRefusal(409, "no_profile", "Create the profile before using its home.");
}

async function ownerListingKey(did: string, token: string): Promise<string> {
  const page = await pdsJson("com.atproto.space.listRecords", token, {
    space: ownerSpaceUri(did),
    repo: did,
    collection: "com.opendatingprotocol.listing",
    limit: "100",
  }).catch((error: unknown) => {
    if (
      error instanceof SpaceRequestError &&
      ["RepoNotFound", "RecordNotFound"].includes(error.code)
    )
      return { records: [] };
    throw error;
  });
  const profile = `${ownerSpaceUri(did)}/${did}/${PROFILE_COLLECTION}/self`;
  const found = (
    Array.isArray(page.records) ? (page.records as { rkey?: unknown; value?: Value }[]) : []
  ).find(
    (item) =>
      typeof item.rkey === "string" &&
      /^[234567abcdefghijklmnopqrstuvwxyz]{13}$/.test(item.rkey) &&
      item.value?.createdBy === ownOrigin() &&
      matchesListingTarget(item.value.profile, profile),
  )?.rkey;
  return typeof found === "string" ? found : newTid();
}

async function assistantManagedSession(
  admin: SupabaseClient,
  actor: AssistantActor,
  keyValue: string,
) {
  const managed = await loadManagedAccount(admin, actor.user_id);
  await leaveOwnAccount(admin, actor.user_id, managed);
  if (!managed?.did) return await profileHomeUnavailable(admin, actor, keyValue);
  const config = homeConfig();
  return { config, ...(await activateManagedIdentity(admin, { id: actor.user_id }, "", managed)) };
}

async function withAssistantProfile<T>(
  admin: SupabaseClient,
  actor: AssistantActor,
  keyValue: string,
  work: (session: Awaited<ReturnType<typeof assistantManagedSession>>, profile: Value) => Promise<T>,
) {
  const session = await assistantManagedSession(admin, actor, keyValue);
  return await withHome(homeById(session.config, session.managed.home).endpoints, async () => {
    const profile = await ownRecord(
      session.did,
      ownerSpaceUri(session.did),
      PROFILE_COLLECTION,
      "self",
      session.token,
    );
    if (!profile) return await profileHomeUnavailable(admin, actor, keyValue);
    return await work(session, profile);
  });
}

async function createAssistantProfile(
  auth: SupabaseClient,
  admin: SupabaseClient,
  actor: AssistantActor,
  keyValue: string,
  args: Record<string, unknown>,
  url: string,
  publicKey: string,
) {
  const account = args.account;
  const household =
    account && typeof account === "object" && !Array.isArray(account)
      ? {
          ...(account as Value),
          me: { genders: (account as Value).genders },
          partners: (account as Value).partners ?? [],
        }
      : null;
  const listing = args.listing;
  if (!listing || typeof listing !== "object" || Array.isArray(listing))
    throw new AssistantRefusal(400, "bad_input", "Profile details are required.");
  const minted = await mintAssistantSession(auth, admin, actor);
  try {
    const config = homeConfig();
    const row = await loadManagedAccount(admin, actor.user_id);
    return await withHome(
      (row ? homeById(config, row.home) : config.primary).endpoints,
      async () => {
        const session = await activateManagedIdentity(
          admin,
          {
            id: actor.user_id,
            email: actor.email,
            email_confirmed_at: actor.email_confirmed_at,
          },
          minted.accessToken,
          row,
        );
        await ensureOwnerSpace(session.did, session.token);
        await admitMember(minted.accessToken, session.token);
        const before = await admin.rpc("assistant_view", { p_key: keyValue });
        if (before.error || !before.data?.state)
          throw new Error("The profile account could not be read");
        const { household: ownHousehold, listing: existingListing } = assistantProfile(
          before.data.state as Value,
          actor.person_id,
        );
        let writtenData: unknown = existingListing;
        if (existingListing) {
          const linked = await admin
            .from("odp_profile_links")
            .select("household_id")
            .eq("household_id", ownHousehold!.id)
            .maybeSingle();
          if (linked.error) throw linked.error;
          if (linked.data)
            throw new AssistantRefusal(
              409,
              "has_profile",
              "This account already has a profile. Use change_profile.",
            );
          // A previous request saved the database action but lost the home write: resume it instead
          // of creating a second profile. This is the same partial-save recovery the app promises.
        } else {
          const written = await admin.rpc("finish_wizard", {
            p_household: household,
            p_listing: listing,
            p_edit_listing_id: null,
            p_key: keyValue,
          });
          if (written.error)
            throw new AssistantRefusal(
              400,
              written.error.hint ?? "bad_input",
              written.error.message,
            );
          writtenData = written.data;
        }
        const view = existingListing
          ? before
          : await admin.rpc("assistant_view", { p_key: keyValue });
        if (view.error || !view.data?.state)
          throw new Error("The new profile could not be read back");
        const space = ownerSpaceUri(session.did);
        const records = await portableRecords(
          view.data.state as Value,
          actor.person_id,
          session.did,
          space,
        );
        await pdsJson(
          "com.atproto.space.putRecord",
          session.token,
          {},
          {
            space,
            repo: session.did,
            collection: PROFILE_COLLECTION,
            rkey: "self",
            record: records.profile,
            validate: false,
          },
        );
        await pdsJson(
          "com.atproto.space.putRecord",
          session.token,
          {},
          {
            space,
            repo: session.did,
            collection: "com.opendatingprotocol.listing",
            rkey: await ownerListingKey(session.did, session.token),
            record: records.listing,
            validate: false,
          },
        );
        await callBind(url, publicKey, minted.accessToken, {
          operation: "bindOwner",
          ownerMemberKey: records.ownerMemberKey,
        });
        await ensureBackup(
          admin,
          config,
          session.managed,
          session.credentials,
          session.did,
          session.token,
        );
        return { ok: true, profile: writtenData };
      },
    );
  } finally {
    await minted.revoke();
  }
}

async function refreshOwner(
  url: string,
  publicKey: string,
  auth: SupabaseClient,
  admin: SupabaseClient,
  actor: AssistantActor,
) {
  const minted = await mintAssistantSession(auth, admin, actor);
  try {
    await callBind(url, publicKey, minted.accessToken, { operation: "refreshOwner" });
  } finally {
    await minted.revoke();
  }
}

async function assistantMedia(
  auth: SupabaseClient,
  admin: SupabaseClient,
  actor: AssistantActor,
  keyValue: string,
  operation: string,
  args: Record<string, unknown>,
  url: string,
  publicKey: string,
) {
  return await withAssistantProfile(admin, actor, keyValue, async (session, profile) => {
    if (operation === "list-media") return mediaView(profile);
    // Files are read and sent to the home first, which can take a while. The change itself is then made
    // to the record as it is at that moment.
    const change = await assistantMediaChange(session.token, profile, operation, args);
    const next = await whenAlone(admin, actor.user_id, async () => {
      const space = ownerSpaceUri(session.did);
      const current = await ownRecord(session.did, space, PROFILE_COLLECTION, "self", session.token);
      if (!current) return await profileHomeUnavailable(admin, actor, keyValue);
      const { images, videos } = gallery(current);
      if (!(await change(images, videos))) return current;
      const record = await assistantInput(() => writeMedia(current, images, videos));
      await pdsJson(
        "com.atproto.space.putRecord",
        session.token,
        {},
        {
          space,
          repo: session.did,
          collection: PROFILE_COLLECTION,
          rkey: "self",
          record,
          validate: false,
        },
      );
      return record;
    });
    if (!next) throw new AssistantRefusal(409, "try_again", PROFILE_BUSY);
    // Saved. An assistant that is told otherwise does it all again, so Browse may follow later.
    await refreshOwner(url, publicKey, auth, admin, actor).catch((error) =>
      console.error("Browse follows the assistant's change with the next refresh", error),
    );
    return mediaView(next);
  });
}

/** The account that keeps the profile this person is in, or null while there is none. */
async function profileLinkOf(admin: SupabaseClient, personId: string): Promise<OwnerLink | null> {
  const person = await admin.from("people").select("household_id").eq("id", personId).maybeSingle();
  if (person.error) throw person.error;
  if (!person.data?.household_id) return null;
  const link = await admin
    .from("odp_profile_links")
    .select(LINK_COLUMNS)
    .eq("household_id", person.data.household_id)
    .maybeSingle();
  if (link.error) throw link.error;
  return link.data as OwnerLink | null;
}

/** Why the server cannot write the record of this profile for this person, or null when it can. */
async function closedTo(
  admin: SupabaseClient,
  actor: AssistantActor,
  link: OwnerLink,
): Promise<OwnAccount | AssistantRefusal | null> {
  const managed = await loadManagedAccount(admin, actor.user_id);
  const own = await ownAccountOf(admin, actor.user_id, managed);
  if (own?.did === link.did) return own;
  if (link.author_user_id && link.author_user_id !== actor.user_id)
    return new AssistantRefusal(
      409,
      "partners_account",
      `This profile is kept in the account of the partner who made it, so only that partner can change it, in ${appName()} or through an assistant of their own.`,
    );
  return !own && managed?.did === link.did && link.space_uri === ownerSpaceUri(link.did)
    ? null
    : homeShut();
}

/**
 * Changes the words of the profile, hides it or shows it again (assistant-change.ts). The account is
 * opened first, so that one that cannot be opened is said before anything has changed. Hiding is the
 * exception: it happens here at once, and holds even when the record cannot say so (odp-bind keeps a
 * profile hidden that was hidden here).
 */
async function assistantChange(
  auth: SupabaseClient,
  admin: SupabaseClient,
  actor: AssistantActor,
  keyValue: string,
  args: Record<string, unknown>,
  url: string,
  publicKey: string,
): Promise<unknown> {
  const change = changeAsked(args);
  const here = () => changeInDatabase(admin, keyValue, change);
  const link = await profileLinkOf(admin, actor.person_id);
  if (!link) return await here();
  const refresh = () =>
    refreshOwner(url, publicKey, auth, admin, actor).catch((error) =>
      console.error("Browse follows the assistant's change with the next refresh", error),
    );
  const inAccount = <T>(work: (records: Records) => Promise<T>): Promise<T> =>
    withAssistantProfile(admin, actor, keyValue, async ({ did, token }) => {
      const space = ownerSpaceUri(did);
      const done = await whenAlone(admin, actor.user_id, async () => ({
        value: await work({
          read: (collection, rkey) => ownRecord(did, space, collection, rkey, token),
          write: async (collection, rkey, record) => {
            await pdsJson(
              "com.atproto.space.putRecord",
              token,
              {},
              { space, repo: did, collection, rkey, record, validate: false },
            );
          },
        }),
      }));
      if (!done) throw new AssistantRefusal(409, "try_again", PROFILE_BUSY);
      return done.value;
    });
  const closed = await closedTo(admin, actor, link);

  if (change.action === "remove_listing") {
    const hidden = await here();
    if (!closed)
      await inAccount((records) => hideRecord(records, link)).then(refresh, (error) =>
        console.error("The profile is hidden here, and its own record does not say so yet", error),
      );
    return hidden;
  }
  // A profile that was hidden here alone is shown again here alone. One that its own record hides would
  // be hidden again by the next refresh.
  const showHere = async () => {
    if (link.author_user_id === actor.user_id) await refresh();
    if (!(await profileLinkOf(admin, actor.person_id))?.active)
      throw new AssistantRefusal(
        409,
        "hidden_at_home",
        `This profile was hidden in the dating account that keeps it, so only the owner of that account can show it again, in ${appName()} on their own device.`,
      );
    return await here();
  };
  if (closed && change.action === "turn_back_on") return await showHere();
  if (closed) throw closed;
  let changed: unknown;
  try {
    changed = await inAccount((records) =>
      changeRecord(admin, keyValue, change, { person_id: actor.person_id, link }, records),
    );
  } catch (error) {
    // the home told only now that the owner chose a password of their own
    if (error instanceof OwnAccount && change.action === "turn_back_on") return await showHere();
    throw error;
  }
  await refresh();
  return changed;
}

const gallery = (profile: Value) => ({
  images: Array.isArray(profile.images) ? ([...profile.images] as Value[]) : [],
  videos: Array.isArray(profile.videos) ? ([...profile.videos] as Value[]) : [],
});

/** Changes the two lists in place; false when they already are as asked. */
type GalleryChange = (images: Value[], videos: Value[]) => boolean | Promise<boolean>;

const sameFile = (item: Value, field: string, blob: Value) => {
  const cid = (value: unknown) => ((value as Value | undefined)?.ref as Value | undefined)?.$link;
  return typeof cid(blob) === "string" && cid(item[field]) === cid(blob);
};

/** Checks what the assistant asks for, sends its files to the home, and says how the gallery changes. */
async function assistantMediaChange(
  token: string,
  profile: Value,
  operation: string,
  args: Record<string, unknown>,
): Promise<GalleryChange> {
  const now = gallery(profile);
  const roomForPicture = (images: Value[]) => {
    if (images.length >= MAX_IMAGES)
      throw new AssistantRefusal(409, "gallery_full", "The profile already has 12 pictures.");
  };
  const roomForVideo = (images: Value[], videos: Value[]) => {
    if (!images.length)
      throw new AssistantRefusal(409, "picture_required", "Add a picture before adding a video.");
    if (videos.length >= MAX_VIDEOS)
      throw new AssistantRefusal(409, "gallery_full", "The profile already has three videos.");
  };
  if (operation === "add-picture") {
    roomForPicture(now.images);
    const media = await assistantInput(() =>
      readSource(args.source, ["image/jpeg", "image/png", "image/webp"], MAX_IMAGE_BYTES),
    );
    await assistantInput(() => requireSquare(media.bytes, media.mime));
    const kind = typeof args.picture_kind === "string" ? args.picture_kind : "photo";
    if (!["photo", "avatar", "game_character"].includes(kind))
      throw new AssistantRefusal(400, "bad_input", "Choose photo, avatar or game_character.");
    const image = await uploadBlob(token, media);
    return (images) => {
      // Asked again after a lost answer: it is there already.
      if (images.some((item) => sameFile(item, "image", image))) return false;
      roomForPicture(images);
      images.push({
        image,
        kind: kind.replaceAll("_", "-"),
        alt: String(args.alt ?? "Profile picture").slice(0, 300),
      });
      return true;
    };
  } else if (operation === "add-video") {
    roomForVideo(now.images, now.videos);
    const duration = Number(args.duration_ms);
    if (!Number.isInteger(duration) || duration < 1 || duration > 30_000)
      throw new AssistantRefusal(400, "bad_input", "Videos must be 30 seconds or shorter.");
    const [video, poster] = await Promise.all([
      assistantInput(() => readSource(args.source, ["video/mp4", "video/webm"], MAX_VIDEO_BYTES)),
      assistantInput(() =>
        readSource(args.poster, ["image/jpeg", "image/png", "image/webp"], MAX_IMAGE_BYTES),
      ),
    ]);
    const observedDuration = Math.round(
      await assistantInput(() => videoDurationMs(video.bytes, video.mime)),
    );
    if (observedDuration > 30_000 || Math.abs(observedDuration - duration) > 1000)
      throw new AssistantRefusal(
        400,
        "bad_input",
        "The video's actual duration must match duration_ms and be 30 seconds or shorter.",
      );
    const [videoBlob, posterBlob] = [
      await uploadBlob(token, video),
      await uploadBlob(token, poster),
    ];
    return (images, videos) => {
      if (videos.some((item) => sameFile(item, "video", videoBlob))) return false;
      roomForVideo(images, videos);
      videos.push({
        video: videoBlob,
        poster: posterBlob,
        durationMs: observedDuration,
        alt: String(args.alt ?? "Profile video").slice(0, 300),
      });
      return true;
    };
  } else if (operation === "remove-media") {
    return (images, videos) => {
      const items = args.media === "video" ? videos : args.media === "picture" ? images : null;
      const index = Number(args.index);
      if (!items || !Number.isInteger(index) || index < 0 || index >= items.length)
        throw new AssistantRefusal(400, "bad_input", "Choose an existing picture or video.");
      items.splice(index, 1);
      return true;
    };
  } else if (operation === "reorder-media") {
    return async (images, videos) => {
      const items = args.media === "picture" ? images : args.media === "video" ? videos : null;
      if (!items) throw new AssistantRefusal(400, "bad_input", "Choose picture or video.");
      const moved = await assistantInput(() => move(items, Number(args.from), Number(args.to)));
      items.splice(0, items.length, ...moved);
      return true;
    };
  } else if (operation === "change-picture-kind") {
    return (images) => {
      const index = Number(args.index);
      const kind = args.picture_kind;
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= images.length ||
        typeof kind !== "string" ||
        !["photo", "avatar", "game_character"].includes(kind)
      )
        throw new AssistantRefusal(400, "bad_input", "Choose an existing picture and its kind.");
      images[index] = { ...images[index], kind: kind.replaceAll("_", "-") };
      return true;
    };
  } else throw new AssistantRefusal(400, "bad_input", "Unknown profile media operation.");
}

// A download address lives five minutes (DOWNLOAD_LINK_MS). It is signed with its own key (derived-key.ts).
const DOWNLOAD_LINK_MS = 5 * 60_000;
const DOWNLOAD_LINK_LABEL = "cherishly odp-managed download link signing v1";

export async function downloadToken(userId: string, now = Date.now()) {
  const payload = new TextEncoder().encode(
    JSON.stringify({ u: userId, e: now + DOWNLOAD_LINK_MS, n: crypto.randomUUID() }),
  );
  const signature = await crypto.subtle.sign("HMAC", await downloadSigningKey(), payload);
  return `${b64url(payload)}.${b64url(new Uint8Array(signature))}`;
}

export async function tokenUser(token: string, now = Date.now()): Promise<string | null> {
  const [raw, sent] = token.split(".");
  if (!raw || !sent) return null;
  try {
    const payload = fromB64url(raw);
    const signature = fromB64url(sent);
    if (!(await crypto.subtle.verify("HMAC", await downloadSigningKey(), signature, payload)))
      return null;
    const value = JSON.parse(new TextDecoder().decode(payload)) as { u?: unknown; e?: unknown };
    return typeof value.u === "string" &&
      typeof value.e === "number" &&
      value.e >= now &&
      value.e <= now + DOWNLOAD_LINK_MS
      ? value.u
      : null;
  } catch {
    return null;
  }
}

const downloadSigningKey = () =>
  derivedKey(DOWNLOAD_LINK_LABEL, { name: "HMAC", hash: "SHA-256", length: 256 }, ["sign", "verify"]);

async function listOwnerRecords(did: string, token: string, collection: string): Promise<Value[]> {
  const records: Value[] = [];
  let cursor: string | undefined;
  do {
    const page = await pdsJson("com.atproto.space.listRecords", token, {
      space: ownerSpaceUri(did),
      repo: did,
      collection,
      limit: "100",
      ...(cursor ? { cursor } : {}),
    });
    if (!Array.isArray(page.records)) throw new Error("Profile records could not be listed");
    records.push(
      ...(page.records as { value?: Value }[])
        .map((item) => item.value)
        .filter((v): v is Value => Boolean(v)),
    );
    cursor = typeof page.cursor === "string" ? page.cursor : undefined;
  } while (cursor && records.length < 1000);
  return records;
}

async function profileDownload(admin: SupabaseClient, userId: string): Promise<Response> {
  const row = await loadManagedAccount(admin, userId);
  if (!row?.did) return new Response("Download link expired", { status: 404 });
  const config = homeConfig();
  return await withHome(homeById(config, row.home).endpoints, async () => {
    const session = await activateManagedIdentity(admin, { id: userId }, "", row);
    const profile = await ownRecord(
      session.did, ownerSpaceUri(session.did), PROFILE_COLLECTION, "self", session.token,
    );
    if (!profile) return new Response("This profile download is no longer available.", { status: 404 });
    const listings = await listOwnerRecords(
      session.did,
      session.token,
      "com.opendatingprotocol.listing",
    );
    const bytes = await backupZip(
      profile,
      listings,
      async (cid) => {
        const query = new URLSearchParams({
          space: ownerSpaceUri(session.did),
          repo: session.did,
          cid,
        });
        const response = await homeFetch(
          `${currentHome().pdsUrl}/xrpc/com.atproto.space.getBlob?${query}`,
          {
            headers: { authorization: `Bearer ${session.token}` },
            redirect: "error",
            signal: AbortSignal.timeout(20_000),
          },
        );
        if (!response.ok) throw new Error("Profile media could not be downloaded");
        return new Uint8Array(await response.arrayBuffer());
      },
      session.did,
      ownerSpaceUri(session.did),
    );
    return new Response(bytes as BodyInit, {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": 'attachment; filename="open-dating-profile-backup.zip"',
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  });
}

async function runAssistantOperation(
  auth: SupabaseClient,
  admin: SupabaseClient,
  input: Input,
  url: string,
  publicKey: string,
  answer: (status: number, value: unknown) => Response,
): Promise<Response> {
  const operation = assistantOperation(input.operation ?? "");
  let actor: AssistantActor;
  try {
    actor = await prepareAssistant(admin, input.key, operation);
  } catch (error) {
    if (error instanceof AssistantRefusal)
      return answer(error.status, { code: error.code, error: error.message });
    throw error;
  }
  try {
    const args = input.args ?? {};
    const keyValue = input.key as string; // prepareAssistant validated it.
    let result: unknown;
    if (operation === "create-profile")
      result = await createAssistantProfile(
        auth,
        admin,
        actor,
        keyValue,
        args,
        url,
        publicKey,
      );
    else if (
      [
        "list-media",
        "add-picture",
        "add-video",
        "remove-media",
        "reorder-media",
        "change-picture-kind",
      ].includes(operation)
    )
      result = await assistantMedia(auth, admin, actor, keyValue, operation, args, url, publicKey);
    else if (operation === "change")
      result = {
        ok: true,
        value: await assistantChange(auth, admin, actor, keyValue, args, url, publicKey),
      };
    else if (operation === "home-settings")
{
      const row = await loadManagedAccount(admin, actor.user_id);
      await leaveOwnAccount(admin, actor.user_id, row);
      result = await homeSettingsView(homeConfig(), row);
    }
    else if (operation === "set-backup") {
      if (args.enabled === undefined && args.backupHome === undefined)
        throw new AssistantRefusal(
          400,
          "bad_input",
          "Say whether the backup is on, or choose a backup home.",
        );
      const session = await assistantManagedSession(admin, actor, keyValue);
      result = await withHome(
        homeById(session.config, session.managed.home).endpoints,
        async () => {
          const response = await changeBackup(
            admin,
            session.config,
            session.managed,
            session.credentials,
            session.token,
            { enabled: args.enabled, backupHome: args.backupHome },
            answer,
          );
          if (!response.ok) {
            const body = (await response.json().catch(() => ({}))) as {
              error?: string;
              code?: string;
            };
            throw new AssistantRefusal(
              response.status,
              body.code ?? "space_write",
              body.error ?? "The backup setting was refused.",
            );
          }
          return await response.json();
        },
      );
    } else if (operation === "download-profile") {
      const token = await withAssistantProfile(admin, actor, keyValue, () =>
        downloadToken(actor.user_id),
      );
      // people open this one: inside a container the functions reach the API at an address nobody else can
      const api = setting("ODP_PUBLIC_API_URL")?.replace(/\/+$/, "") ?? url;
      result = {
        ok: true,
        url: `${api}/functions/v1/odp-managed?download=${encodeURIComponent(token)}`,
        expires_at: new Date(Date.now() + DOWNLOAD_LINK_MS).toISOString(),
      };
    } else throw new AssistantRefusal(400, "bad_input", "Unknown profile home operation.");
    await finishAssistantAudit(admin, actor, operation, "succeeded");
    return answer(200, result);
  } catch (caught) {
    const error = caught instanceof OwnAccount
      ? new AssistantRefusal(409, caught.code, caught.forAssistant)
      : caught instanceof HomeBusy ? new AssistantRefusal(caught.status, caught.code, caught.message) : caught;
    const refusal = error instanceof AssistantRefusal;
    await finishAssistantAudit(admin, actor, operation, refusal ? "refused" : "failed");
    if (refusal) return answer(error.status, { code: error.code, error: error.message });
    console.error("Assistant profile-home operation failed", error);
    return answer(503, {
      code: "space_write",
      error: "The profile home could not complete that action. Try again.",
    });
  }
}

/** The database as anybody may use it (`auth` checks who asks) and as only this server may. */
function functionClients() {
  const url = Deno.env.get("SUPABASE_URL");
  const publishable = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}") as Record<string, string>;
  const secret = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}") as Record<string, string>;
  const publicKey = publishable.default ?? Deno.env.get("SUPABASE_ANON_KEY");
  const adminKey = secret.default ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !publicKey || !adminKey) throw new Error("Supabase function keys are unavailable");
  const auth = createClient(url, publicKey, { auth: { persistSession: false } });
  const admin = createClient(url, adminKey, { auth: { persistSession: false } });
  return { url, publicKey, auth, admin };
}

export async function handle(request: Request): Promise<Response> {
  const stagingOrigin = Deno.env.get("ODP_MANAGED_STAGING_ORIGIN");
  const permittedStagingOrigin = stagingOrigin && /^https:\/\/[a-z0-9.-]+(?::\d+)?$/.test(stagingOrigin) ? stagingOrigin : null;
  const origin = request.headers.get("origin");
  const allowedOrigin = origin && permittedStagingOrigin && origin === permittedStagingOrigin
    ? origin : acceptedOrigin(origin) ?? "https://cherishly.love";
  const headers = { ...cors, "access-control-allow-origin": allowedOrigin };
  const answer = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST" && request.method !== "GET") return answer(405, { error: "Method not allowed" });
  if (request.method === "POST" && request.headers.has(CALL_HEADER))
    return await answerAccountCall(request, functionClients, headers);
  let input: Input = {};
  if (request.method === "POST") {
    const body = await readJsonObject(request, MANAGED_JSON_BYTES);
    if ("error" in body) return answer(body.status, { error: body.error });
    if (body.value.operation !== undefined && typeof body.value.operation !== "string")
      return answer(400, { error: "Unknown operation" });
    input = body.value as Input;
  }
  const first = await handleOnce(request, input, answer);
  // A takeover moved the member to another home while this request ran. Retry the parsed input
  // there without keeping a second copy of the incoming stream.
  if (first.status === 409 && (await first.clone().json().catch(() => ({})) as { code?: string }).code === "home_changed")
    return await handleOnce(request, input, answer);
  return first;
}

async function handleOnce(
  request: Request,
  input: Input,
  answer: (status: number, value: unknown) => Response,
): Promise<Response> {
  try {
    const bearer = request.headers.get("authorization")?.replace(/^Bearer /i, "") ?? "";
    const { url, publicKey, auth, admin } = functionClients();
    if (request.method === "GET") {
      const token = new URL(request.url).searchParams.get("download") ?? "";
      const userId = await tokenUser(token);
      if (!userId) return answer(404, { error: "This download address has expired." });
      return await profileDownload(admin, userId);
    }
    if (input.operation === "migrate-owner") return await operatorMigration(admin, bearer, input.householdId, answer);
    if (input.operation === "copy-chats") return await answerCopyChats(admin, auth, bearer, chatCopyDeps(admin), answer);
    if (input.operation === "assistant-interests") return await changeAssistantInterests(admin, input, answer);
    if (input.operation?.startsWith("assistant-") && ![
      "assistant-interests", "assistant-intimate-settings", "assistant-save-intimate-settings", "assistant-intimate-view",
    ].includes(input.operation)) return await runAssistantOperation(auth, admin, input, url, publicKey, answer);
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
    if (authError || !user || !user.email_confirmed_at) return answer(401, { error: `Sign in to ${appName()} first` });
    const { data: account, error: accountError } = await admin.from("accounts")
      .select("person_id, age, adult_confirmed_at, consent_at").eq("user_id", user.id).single();
    if (accountError || !account || account.age < 18 || !account.adult_confirmed_at || !account.consent_at)
      return answer(403, { error: `You need an adult account on ${appName()}` });
    const deleting = input.operation === "delete-everything";
    if (deleting && account.person_id !== input.personId)
      return answer(409, { code: "profile_changed", error: "Your profile changed. Open your account and try again." });
    const config = homeConfig();
    const ownRow = await loadManagedAccount(admin, user.id);
    // Set when only the member's own browser can act on their account (issue #331).
    const own = await ownAccountOf(admin, user.id, ownRow);
    const operation = deleting ? "retire" : input.operation;
    // Everything below talks to the member's own home, which is the one their account was created on.
    const work = withHome((ownRow ? homeById(config, ownRow.home) : config.primary).endpoints, async () => {
    if (["intimate-settings", "save-intimate-settings", "intimate-view", "intimate-retire"].includes(input.operation ?? "")) {
      const open = intimateOwnerSession(admin, user, bearer);
      try {
        // Reading a match's tags needs a proof from the reader's account, which the server cannot give here.
        if (own && input.operation === "intimate-view") return answer(200, { ok: true, tagsByPerson: {} });
        if (input.operation === "intimate-view") return answer(200, await viewIntimateTags(admin, user.id, open, input.personIds));
        if (input.operation === "intimate-retire") {
          const ownSpaces = await retireIntimateSettings(admin, user.id, own ? null : open);
          await sealIntimateCopy(config, ownRow, null);
          if (!own) await handOverAccount(admin, config, user, bearer, ownRow);
          return answer(200, { ok: true, ...(own ? { ownSpaces } : {}) });
        }
        if (own) throw own;
        const result = await ownerIntimateSettings(admin, user.id, open,
          input.operation === "save-intimate-settings", input.settings, true);
        if (input.operation === "save-intimate-settings") await sealIntimateCopy(config, ownRow, (result as { settings?: unknown }).settings ?? null);
        return answer(200, result);
      } catch (error) { return intimateResponseError(error, answer, input.operation === "intimate-settings"); }
    }
    if (!["session", "owner-session", "status", "export", "home-settings", "set-backup", "leave-look", "leave", "retire", "retire-sharing", "profile-sharing", "set-profile-sharing"].includes(operation ?? ""))
      return answer(400, { error: "Unknown operation" });
    if (input.operation === "status") {
      return answer(200, { managed: Boolean(ownRow?.did) && !own, did: own?.did ?? ownRow?.did ?? null });
    }
    if (input.operation === "home-settings" || input.operation === "set-backup") {
      // The home and its backup copy are Cherishly's to set only for an account Cherishly keeps.
      if (input.operation === "home-settings") return answer(200, await homeSettingsView(config, own ? null : ownRow));
      if (own) throw own;
      if (!ownRow) return answer(409, { error: "Your profile is not created yet." });
      const session = await activateManagedIdentity(admin, user, bearer, ownRow);
      return await changeBackup(admin, config, session.managed, session.credentials, session.token, input, answer);
    }
    if (input.operation === "leave-look" || input.operation === "leave")
      return await answerLeaving(admin, config, user, bearer, ownRow, own, input.operation === "leave-look", answer);
    if (own && operation !== "retire") throw own;
    // A tab from before 0.15.2 asks for the account's token, which no browser gets any more (account-call.ts).
    // Its code shows the server's own words for this one code only.
    if (operation === "session" || (operation === "owner-session" && input.handle !== true))
      return answer(409, { code: "address_taken", error: `Reload ${appName()} to go on.` });

    const { data: person, error: personError } = await admin.from("people")
      .select("household_id, joined").eq("id", account.person_id).maybeSingle();
    if (personError) throw personError;
    const deleteHousehold = deleting && person?.joined && person.household_id === input.householdId ? person.household_id : null;
    if (deleting && (!deleteHousehold || !(await onlyJoinedMember(admin, deleteHousehold, account.person_id))))
      return answer(409, { code: "profile_changed", error: "Your profile changed. Open your account and try again." });
    let link: OwnerLink | null = null;
    // Account deletion by the last joined member of a household whose profile link someone else
    // made (who has since left, or whose account is gone and the link's author with it). Their own
    // portable identity is retired as usual; delete_my_account then removes the household and its link.
    let lastMemberRetire = false;
    if (person?.household_id) {
      const { data: linked, error: linkError } = await admin.from("odp_profile_links")
        .select(LINK_COLUMNS).eq("household_id", person.household_id).maybeSingle();
      if (linkError) throw linkError;
      link = linked as OwnerLink | null;
      if (operation === "retire" && link && link.author_user_id !== user.id && person.joined === true)
        lastMemberRetire = await onlyJoinedMember(admin, person.household_id, account.person_id);
      const { data: existingManaged, error: managedError } = await admin.from("odp_managed_accounts")
        .select("did").eq("user_id", user.id).maybeSingle();
      if (managedError) throw managedError;
      if (!lastMemberRetire && linked?.did && linked.did !== (own?.did ?? existingManaged?.did))
        return answer(409, { error: "This profile already has a portable identity" });
    }
    const mayRetire = !link || link.author_user_id === user.id || lastMemberRetire;
    if (deleting && own && (link?.author_user_id !== user.id || !own.did || link.did !== own.did || input.clearedOwnDid !== own.did))
      return answer(409, { code: "no_permission", error: "Allow this device to clear your dating account first." });
    if (deleting && !own && input.clearedOwnDid != null)
      return answer(409, { code: "profile_changed", error: "Your dating account changed. Open your account and try again." });

    let memberClient: SupabaseClient | undefined;
    const asPerson = () => memberClient ??= createClient(url, publicKey, {
      auth: { persistSession: false },
      global: { headers: { Authorization: `Bearer ${bearer}` } },
    });
    const retired = (result: { ok: true; did: string | null; copyLeft?: boolean }) => {
      if (!deleteHousehold) return answer(200, result);
      if (result.copyLeft)
        return answer(409, { code: "backup_left", error: "The backup copy could not be deleted yet. Try again in a few minutes." });
      return finishDeleteEverything(admin, asPerson(), deleteHousehold, account.person_id, answer);
    };

    const current = ownRow;
    if (operation === "retire") {
      if (!mayRetire) return answer(403, { error: "Only the profile owner can retire it" });
      // The legacy, Telegram and admin paths use "retire" too. Recheck sole membership under
      // the same lock that accepts a join before allowing any of them to change a dating home.
      if (person?.household_id) {
        const { data: reserved, error } = await asPerson().rpc("begin_solo_account_deletion", {
          p_household_id: person.household_id,
        });
        if (error?.hint === "profile_changed")
          return answer(409, { code: "profile_changed", error: "Your profile changed. Open your account and try again." });
        if (error) throw error;
        if (reserved !== true) throw new Error("Could not reserve the profile for deletion");
      }
      let ownSpaces: string[];
      try { ownSpaces = await retireIntimateSettings(admin, user.id, own ? null : intimateOwnerSession(admin, user)); }
      catch (error) { return intimateResponseError(error, answer); }
      if (own) {
        const left = await forgetOwnAccount(admin, config, ownRow, link && link.author_user_id === user.id ? link : null, "empty");
        if (deleting) return retired({ ok: true, did: own.did, ...left });
        return answer(200, { ok: true, did: own.did, own: own.code, ownSpaces, ...left });
      }
      if (current) await holdCopies(admin, user.id);
    }
    if (!current && operation === "retire") return retired({ ok: true, did: null });
    if (!current && input.operation === "retire-sharing") return answer(409, { error: `This profile is not managed by ${appName()}` });
    if (!current && input.operation === "export") return answer(404, { error: "No portable account to export" });
    if (!current && !user.email) return answer(403, { error: "Confirm your email address before creating a profile" });
    // The recovery file is permanent control of the member's identity: it outlives a password
    // reset and the account itself. So it needs a fresh sign-in a stolen session cannot make by
    // itself, not just a valid session, and at most three a day. Every ask is logged with what came of it.
    let exportAsk: number | null = null;
    if (input.operation === "export") {
      const sessionId = sessionIdOf(bearer);
      if (!signedInRecently(bearer)) {
        const { error: logError } = await admin.rpc("log_recovery_export_refusal", {
          p_user_id: user.id, p_session_id: sessionId, p_reason: "sign_in_too_old",
        });
        if (logError) console.error("Could not log a refused recovery file ask", logError);
        return answer(403, { code: "recent_sign_in", error: RECENT_SIGN_IN });
      }
      const { data: ask, error: limitError } = await admin.rpc("claim_recovery_export", {
        p_user_id: user.id, p_session_id: sessionId,
      });
      if (limitError) throw limitError;
      if (typeof ask !== "number") return answer(429, { code: "export_limit", error: EXPORT_LIMIT });
      exportAsk = ask;
    }
    let session: Awaited<ReturnType<typeof activateManagedIdentity>>;
    try {
      session = await activateManagedIdentity(admin, user, bearer, current);
    } catch (error) {
      // busy, or the home changed: the ask is logged as failed and does not use up one of the three
      if (exportAsk !== null) await finishRecoveryExport(admin, exportAsk, false);
      throw error;
    }
    const { managed, credentials, did, token: accessJwt } = session;
    if (exportAsk !== null) {
      if (!(await finishRecoveryExport(admin, exportAsk, true)))
        throw new Error("The recovery file ask ran out before it could be given");
      return answer(200, {
        did, handle: managed.handle, password: credentials.password,
        recoveryKey: credentials.recoveryKey, recoveryDid: credentials.recoveryDid,
      });
    }
    if (operation === "retire" || operation === "retire-sharing") {
      if (!mayRetire) return answer(403, { error: "Only the profile owner can retire it" });
      if (operation === "retire") {
        await emptyAccount(admin, config, session, link, bearer);
        return retired({ ok: true, did });
      }
      if (!(await retireProfileSharing(admin, config, session, link, bearer))) return answer(409, { error: SHARING_BUSY });
      return answer(200, { ok: true, did });
    }
    if (link) await moveExistingOwner(admin, link, did, user.id, accessJwt);
    await backOnSharingList(did, accessJwt, link);
    const native = await ensureOwnerSpace(did, accessJwt);
    if (!link && !sameApps(withoutStandby(native.allowedApps), [currentHome().clientId]))
      return answer(409, { error: `A new profile must use a Space that only ${appName()} can read.` });
    await admitMember(bearer, accessJwt);
    // Sign-up, or switching the backup on: the copy starts here, once the member's Space exists.
    // Not for a profile that was taken off this app: its backup copy has just been deleted.
    if (link?.active !== false) await ensureBackup(admin, config, managed, credentials, did, accessJwt);
    const sharingSettings = input.operation === "profile-sharing" || input.operation === "set-profile-sharing";
    if (sharingSettings || managed.sharing_mode === "all" || managed.directory_pending) {
      if (input.operation === "set-profile-sharing" && !link)
        return answer(409, { error: "Publish the profile before sharing it with other apps." });
      const result = await updateSharing(admin, managed, did, accessJwt, bearer, input, Boolean(link));
      if (!result) return answer(409, { error: SHARING_BUSY });
      if ("invalid" in result) return answer(400, { error: "Choose the connected apps you want to use." });
      if ("notPublished" in result) return answer(409, { error: "Publish the profile before sharing it with other apps." });
      if (sharingSettings) return answer(200, { ok: true, ...result });
    }
    if (!native.allowedApps.includes(currentHome().clientId)) return answer(409, { error: `This Space does not allow ${appName()}.` });
    const { id: home, pdsUrl } = currentHome();
    const opened = await newHandle({ user: user.id, did, home, token: accessJwt });
    return answer(200, { ok: true, did, ...opened, spaceUri: ownerSpaceUri(did), pdsUrl });
    });
    if (deleting) {
      // Keep finishing after the browser goes away while reporting errors to a tab that stays open.
      const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: (work: Promise<unknown>) => void } }).EdgeRuntime;
      runtime?.waitUntil?.(work.catch(() => undefined));
    }
    return await work;
  } catch (error) {
    if (error instanceof OwnAccount) return answer(409, error.reply);
    if (error instanceof NotYet) return answer(409, { code: error.code, error: error.message });
    if (error instanceof AddressTaken) return answer(409, { code: "address_taken", error: error.message });
    if (error instanceof HomeBusy) return answer(error.status, { code: error.code, error: error.message });
    if (error instanceof HomeChanged) return answer(409, { code: "home_changed", error: "Your profile moved to another home. Try again." });
    if (error instanceof ManagedIdentityBusy || error instanceof AccountBusy) return answer(409, { code: "try_again", error: "Your profile is being prepared. Try again." });
    console.error("Managed profile session failed", error);
    return answer(503, { error: "Your profile could not be prepared. Try again." });
  }
}

if (import.meta.main) Deno.serve(handle);
