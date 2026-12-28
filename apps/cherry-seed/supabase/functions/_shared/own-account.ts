// An account the server must leave alone: its owner connected it themselves (odp_connected_accounts),
// or chose a password of their own at its home, so the sealed one Cherishly holds no longer opens it
// (odp_managed_accounts.own_password_at, migration 0106).
//
// Every server job that signs in with a sealed password asks `leaveOwnAccount` first and hands a
// refused sign-in to `ownPasswordChosen`. The row is never deleted: it is marked, so no job tries the
// password again, and the member's own browser takes over once they allow Cherishly at the home.
import type { SupabaseClient } from "@supabase/supabase-js";
import { homeFetch } from "./home-fetch.ts";
import { appName } from "./settings.ts";

/** A home refused a request. `code` is the home's own word for it ("" when it gave none). */
export class HomeRefusal extends Error {
  constructor(
    public status: number,
    public code: string,
    operation: string,
  ) {
    super(`PDS ${operation} failed (${status})`);
  }
}

export type OwnAccountCode = "own_account" | "own_password";

const TO_THE_MEMBER: Record<OwnAccountCode, () => string> = {
  own_account: () => `This dating account is your own. Allow ${appName()} on this device to change it here.`,
  own_password: () =>
    `You chose your own password for your account. Allow ${appName()} again to keep your profile and chats up to date.`,
};
const TO_AN_ASSISTANT: Record<OwnAccountCode, () => string> = {
  own_account: () =>
    `This profile is kept in the owner's own dating account, so only they can change it, in ${appName()} on their own device.`,
  own_password: () =>
    `The owner chose their own password for this dating account, so they need to open ${appName()} and allow it again before you can change the profile.`,
};

/** The server may not act on this account. The message is for the member; `forAssistant` for the assistant door. */
export class OwnAccount extends Error {
  constructor(
    public code: OwnAccountCode,
    public did: string | null,
  ) {
    super(TO_THE_MEMBER[code]());
  }
  get forAssistant(): string {
    return TO_AN_ASSISTANT[this.code]();
  }
  /** What the browser is told: it goes on with the member's own permission for this account. */
  get reply() {
    return { code: this.code, did: this.did, error: this.message };
  }
}

type Row = { did: string | null; own_password_at?: string | null };

/** Why the server must leave this member's account alone, or null when it may go on. */
export async function ownAccountOf(
  admin: SupabaseClient,
  userId: string,
  managed: Row | null,
): Promise<OwnAccount | null> {
  // A working managed account and a connected one never exist together (migration 0106).
  if (managed && !managed.own_password_at) return null;
  const { data, error } = await admin
    .from("odp_connected_accounts")
    .select("did")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (data) return new OwnAccount("own_account", data.did as string);
  return managed?.own_password_at ? new OwnAccount("own_password", managed.did) : null;
}

/** Throws OwnAccount when the server must leave this member's account alone. */
export async function leaveOwnAccount(
  admin: SupabaseClient,
  userId: string,
  managed: Row | null,
): Promise<void> {
  const own = await ownAccountOf(admin, userId, managed);
  if (own) throw own;
}

/** The two answers a home gives to a password that is not the account's (any more). */
const passwordRefused = (error: unknown) =>
  error instanceof HomeRefusal &&
  error.status === 401 &&
  ["AuthenticationRequired", "AuthRequired", "AuthFactorTokenRequired"].includes(error.code);

/**
 * Did the home refuse the sealed password because the account's owner chose another one? Then the row
 * is marked and the answer is true. A home that is away, busy, or no longer has the account is none of
 * that: the home must still list the account as active, and nothing is marked otherwise.
 */
export async function ownPasswordChosen(
  admin: SupabaseClient,
  managed: { user_id: string; did: string; handle: string },
  pdsUrl: string,
  refusal: unknown,
): Promise<boolean> {
  if (!passwordRefused(refusal)) return false;
  const response = await homeFetch(
    `${pdsUrl}/xrpc/com.atproto.sync.getRepoStatus?${new URLSearchParams({ did: managed.did })}`,
    { redirect: "error", signal: AbortSignal.timeout(8000) },
  ).catch(() => null);
  if (!response?.ok) return false;
  const status = (await response.json().catch(() => ({}))) as { did?: unknown; active?: unknown };
  if (status.did !== managed.did || status.active !== true) return false;
  // The handle changes when a standby home takes the account over, and the password with it: a row that
  // changed since it was read is not marked.
  const { error } = await admin
    .from("odp_managed_accounts")
    .update({ own_password_at: new Date().toISOString() })
    .eq("user_id", managed.user_id)
    .eq("did", managed.did)
    .eq("handle", managed.handle)
    .is("own_password_at", null);
  if (error) throw error;
  console.error(
    "A member chose their own password at their home; the server stops using the old one",
  );
  return true;
}
