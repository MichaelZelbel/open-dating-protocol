import type { SupabaseClient } from "@supabase/supabase-js";
import { setBackupEmail, type BackupHome } from "./backup-adapter.ts";
import { StandbyError, type StandbyStatus } from "./standby.ts";

/**
 * The backup home gets the member's confirmed email address (db/migrations/0105_chat_copies.sql), so
 * after a takeover the member can sign in there by themself, without Cherishly. The address is never
 * put into a log line or an error. A backup home whose service does not know the field yet goes on as
 * before and is asked again a day later.
 */

/** The address, or null when the member has none that anyone reads. With `unsentAt`, only when that home lacks it. */
export async function memberEmail(admin: SupabaseClient, userId: string, unsentAt?: string): Promise<string | null> {
  const { data, error } = await admin.rpc("backup_email", { p_user: userId, p_unsent_at: unsentAt ?? null });
  if (error) { console.error("The address for the backup home could not be read", error.code); return null; }
  return typeof data === "string" && data ? data : null;
}

/** The home said in its status that it keeps the address. An older service says nothing about it. */
export const keepsEmail = (status: StandbyStatus | null): boolean => status?.memberEmail === true;

export async function noteBackupEmail(admin: SupabaseClient, userId: string, homeId: string, email: string, kept: boolean): Promise<void> {
  const { error } = await admin.rpc("note_backup_email", { p_user: userId, p_home: homeId, p_email: email, p_kept: kept });
  if (error) console.error("What the backup home has could not be saved", error.code);
}

/** For a backup that exists already: sends the address once, and again after it changed. Never throws. */
export async function keepBackupEmail(admin: SupabaseClient, userId: string, did: string, backup: BackupHome): Promise<void> {
  try {
    const email = await memberEmail(admin, userId, backup.id);
    if (!email) return;
    const status = await setBackupEmail(did, backup, email).catch((error: unknown) => {
      console.warn(`The backup home did not take the address (${error instanceof StandbyError ? error.status : "no answer"})`);
      return null;
    });
    await noteBackupEmail(admin, userId, backup.id, email, keepsEmail(status));
  } catch { console.error("The address for the backup home could not be sent"); }
}
