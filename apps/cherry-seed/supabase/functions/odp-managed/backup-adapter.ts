import type { P256Keypair } from "@atproto/crypto";
import { canonicalPolicy, connectedApps, getSpacePolicy, pdsJson, setSpacePolicy } from "../_shared/owner-spaces.ts";
import { giveChatsTo } from "../_shared/chat-copies.ts";
import {
  acknowledgeTakeover, addStandbyKey, beginEnrollment, completeEnrollment, deleteSealed, enrollmentStatus, fetchTakeover,
  isStandbyClient, newKeyPair, plcData, putSealed, removeEnrollment, removeKeys, setMemberEmail, StandbyError, type Jwk, type StandbyService,
  type StandbyStatus, type Takeover, verifyDeletionReceipt,
} from "./standby.ts";

/**
 * Keeps the second copy of a member's profile on a standby home (open-dating-protocol,
 * docs/STANDBY-HOME.md). The member does and chooses nothing. Everything runs on Cherishly's server
 * with the keys it already holds, inside the member's primary home's scope (`withHome`), so the
 * member's Space and policy calls reach the primary home.
 */

/** What Cherishly remembers per standby home, kept inside the member's encrypted secret. */
export type StandbySlot = {
  deliveryPublic: Jwk; deliveryPrivate: Jwk;
  rotationKey?: string; clientId?: string; pds?: string;
  /** The primary home's own keys on the identity entry when enrolling: removed after a takeover. */
  deadKeys?: string[];
};
export type StandbyState = Record<string, StandbySlot>;

/** A home as the adapter sees it: where its standby service is and the token for it. Never a key. */
export type BackupHome = { id: string; name: string; pdsUrl: string; accounts: string; standbyToken?: string };

export type BackupContext = {
  did: string;
  /** Session at the primary home. */
  token: string;
  recovery: P256Keypair;
  state: StandbyState;
  /** The member's confirmed address, for their own sign-in at the backup home after a takeover. */
  email?: string | null;
  /** Persists `state` (called after each step that must survive a crash). */
  save: () => Promise<void>;
};

const service = (home: BackupHome): StandbyService => {
  if (!home.standbyToken) throw new Error(`Home ${home.id} has no standby token configured`);
  return { url: home.accounts, token: home.standbyToken };
};

/** Cherishly's own sealing key: the standby holds records sealed to it and can never read them. */
export function sealingKey(): { publicJwk: Jwk; privateJwk: Jwk } | null {
  const raw = Deno.env.get("ODP_SEALING_KEY");
  if (!raw) return null;
  const privateJwk = JSON.parse(raw) as Jwk;
  return { privateJwk, publicJwk: { kty: "EC", crv: "P-256", x: privateJwk.x, y: privateJwk.y } };
}

/** The member's chats are readable by the same backup as the profile, and by nobody else. */
const giveChats = (ctx: BackupContext, reader: string | null, insteadOf?: string) =>
  giveChatsTo((path, params, body) => pdsJson(path, ctx.token, params, body), ctx.did, reader, insteadOf);

/** Start (or resume) the copy at `backup`. `replace` is the standby this one replaces in a switch. */
export async function enrollBackup(ctx: BackupContext, backup: BackupHome, replace?: BackupHome): Promise<StandbyStatus> {
  const svc = service(backup);
  // A copy that is already active (a retry after something later failed) is not enrolled a second time.
  const active = await enrollmentStatus(svc, ctx.did).catch((error: unknown) => {
    if (error instanceof StandbyError && error.status === 404) return null;
    throw error;
  });
  if (active?.status === "active" && ctx.state[backup.id]?.rotationKey && ctx.state[backup.id]?.clientId) return active;
  const slot = ctx.state[backup.id] ??= await (async () => {
    const keys = await newKeyPair();
    return { deliveryPublic: keys.publicJwk, deliveryPrivate: keys.privateJwk };
  })();
  const [native, apps, before] = await Promise.all([getSpacePolicy(ctx.did, ctx.token), connectedApps(), plcData(ctx.did)]);
  const shared = native.allowedApps.filter((clientId) => !isStandbyClient(clientId));
  const sharedAppIds = apps.filter((app) => shared.includes(app.clientId)).map((app) => app.id);
  const ours = new Set([ctx.recovery.did(), slot.rotationKey, ...Object.values(ctx.state).map((item) => item.rotationKey)]);
  slot.deadKeys ??= before.rotationKeys.filter((key) => !ours.has(key));
  const wanted = { did: ctx.did, recoveryKey: ctx.recovery.did(), deliveryKey: slot.deliveryPublic, sharedAppIds };
  const begun = await beginEnrollment(svc, { ...wanted, ...(ctx.email ? { memberEmail: ctx.email } : {}) }).catch((error: unknown) => {
    // An address this standby does not take is no reason to have no backup.
    if (ctx.email && error instanceof StandbyError && error.status === 400) return beginEnrollment(svc, wanted);
    throw error;
  });
  // The standby's reader identity is fixed by where it lives; never take a self-reported one into the policy.
  if (begun.standbyClientId !== `${backup.accounts}/v1/standby/client-metadata.json`)
    throw new Error(`Home ${backup.id} named an unexpected reader identity`);
  const stale = slot.rotationKey && slot.rotationKey !== begun.rotationKey ? [slot.rotationKey] : [];
  slot.rotationKey = begun.rotationKey; slot.clientId = begun.standbyClientId; slot.pds = begun.standbyPds;
  await ctx.save();
  const old = replace ? ctx.state[replace.id] : undefined;
  await addStandbyKey(ctx.did, ctx.recovery, begun.rotationKey, [...stale, ...(old?.rotationKey ? [old.rotationKey] : [])]);
  const allowed = native.allowedApps.filter((clientId) => clientId !== old?.clientId);
  if (!allowed.includes(begun.standbyClientId)) allowed.push(begun.standbyClientId);
  await setSpacePolicy(ctx.did, ctx.token, canonicalPolicy(allowed));
  await giveChats(ctx, begun.standbyClientId);
  return await completeEnrollment(svc, ctx.did);
}

/** Stop the copy and have it deleted: the standby's reader access and key go first, then the copy, with proof. */
export async function withdrawBackup(ctx: BackupContext, backup: BackupHome): Promise<void> {
  const slot = ctx.state[backup.id];
  if (!slot) return;
  const svc = service(backup);
  // The chats first; the standby deletes its copy only when neither Space names it any more.
  if (slot.clientId && ctx.token) await giveChats(ctx, null, slot.clientId);
  if (slot.rotationKey) await removeKeys(ctx.did, ctx.recovery, [slot.rotationKey]);
  // Without a token (the account is its owner's own) their browser takes the reader off both lists.
  if (slot.clientId && ctx.token) {
    const native = await getSpacePolicy(ctx.did, ctx.token);
    if (native.allowedApps.includes(slot.clientId))
      await setSpacePolicy(ctx.did, ctx.token, canonicalPolicy(native.allowedApps.filter((clientId) => clientId !== slot.clientId)));
  }
  try {
    const proof = await removeEnrollment(svc, ctx.did);
    if (slot.clientId) await verifyDeletionReceipt(proof, { standbyClientId: slot.clientId, did: ctx.did, standbyPds: slot.pds });
  } catch (error) {
    if (!(error instanceof StandbyError && error.status === 404)) throw error;
  }
  delete ctx.state[backup.id];
  await ctx.save();
}

/** Account deletion or profile retirement: the copy goes with the profile. */
export const removeBackupCopy = withdrawBackup;

export async function backupStatus(did: string, backup: BackupHome): Promise<StandbyStatus | null> {
  try { return await enrollmentStatus(service(backup), did); }
  catch (error) {
    if (error instanceof StandbyError && error.status === 404) return null;
    throw error;
  }
}

/** Only for backup-email.ts, which remembers whether the home has it. */
export const setBackupEmail = (did: string, backup: BackupHome, email: string): Promise<StandbyStatus> =>
  setMemberEmail(service(backup), did, email);

/** The intimate settings, sealed to Cherishly's own key. The standby stores ciphertext it cannot open. */
export async function sealIntimate(did: string, backup: BackupHome, settings: unknown): Promise<void> {
  const key = sealingKey();
  if (!key) return; // without a sealing key nothing intimate is ever sent
  await putSealed(service(backup), did, "intimate", key.publicJwk, new TextEncoder().encode(JSON.stringify(settings)));
}
export async function dropSealedIntimate(did: string, backup: BackupHome): Promise<void> {
  try { await deleteSealed(service(backup), did, "intimate"); }
  catch (error) { if (!(error instanceof StandbyError && error.status === 404)) throw error; }
}

/** Has the standby taken the account over? If so, what it made (opened with our keys). */
export async function takenOver(did: string, backup: BackupHome, slot: StandbySlot): Promise<Takeover | null> {
  const svc = service(backup);
  const status = await backupStatus(did, backup).catch(() => null);
  if (status?.status !== "taken-over") return null;
  return await fetchTakeover(svc, did, slot.deliveryPrivate, sealingKey()?.privateJwk);
}

/** After the new home is recorded as the member's home: drop the dead home's keys and tell the standby it is done. */
export async function finishTakeover(ctx: Pick<BackupContext, "did" | "recovery">, backup: BackupHome, deadKeys: string[]): Promise<void> {
  await removeKeys(ctx.did, ctx.recovery, deadKeys);
  await acknowledgeTakeover(service(backup), ctx.did);
}
