// Members whose dating account is their own (issue #331): one they brought from another app, or one
// made here whose password they have since chosen themselves. The app's server holds no way in to it,
// so only this browser can write there, and only while its owner allows it.
import { appName } from "@/config/settings";
import { db } from "@/lib/cherishly/client";

export type DatingAccount = { did: string; state: "managed" | "own" | "own_password" };
type OwnAccount = DatingAccount & { state: "own" | "own_password" };

/** Heard by the notice and the settings when an account was connected or allowed again. */
export const ACCOUNT_CHANGED = "cherishly:dating-account";

const REMEMBERED_MS = 10 * 60_000;
let remembered: (OwnAccount & { userId: string; until: number }) | null = null;
/** the last try to open an own account in this browser failed */
let shut = false;
/** why the server could not open an account for this member at the last try, in its words */
let refused = "";
const IN_ITS_WORDS: readonly unknown[] = ["address_taken", "too_many_requests"];

/** The dating account behind the signed-in member's own profile, or null when there is none yet. */
export async function myDatingAccount(): Promise<DatingAccount | null> {
  const { data, error } = await db().rpc("my_odp_account");
  if (error) throw error;
  const account = data as Partial<DatingAccount> | null;
  if (!account) return null;
  if (
    typeof account.did !== "string" ||
    (account.state !== "managed" && account.state !== "own" && account.state !== "own_password")
  )
    throw new Error("The dating account could not be read");
  return { did: account.did, state: account.state };
}

/** The own account the server named for this login a short while ago, so it is not asked each time. */
export function rememberedOwnAccount(userId: string): OwnAccount | null {
  return remembered?.userId === userId && remembered.until > Date.now() ? remembered : null;
}

/** Reads the server's refusal to open an account that is the member's own; null for any other, and for none. */
export async function ownAccountRefusal(
  userId: string,
  error: { context?: unknown } | null,
): Promise<OwnAccount | null> {
  refused = "";
  if (!(error?.context instanceof Response) || ![409, 429].includes(error.context.status))
    return null;
  const reply = (await error.context.json().catch(() => null)) as Record<string, unknown> | null;
  if (IN_ITS_WORDS.includes(reply?.["code"]) && typeof reply?.["error"] === "string")
    refused = reply["error"];
  const state =
    reply?.["code"] === "own_account"
      ? ("own" as const)
      : reply?.["code"] === "own_password"
        ? ("own_password" as const)
        : null;
  const did = reply?.["did"];
  if (!state || typeof did !== "string") return null;
  remembered = { did, state, userId, until: Date.now() + REMEMBERED_MS };
  // found out just now that the password was changed: the app says so at once
  if (state === "own_password") tellAccountChanged();
  return remembered;
}

export function noteOwnAccountOpen(open: boolean): void {
  shut = !open;
}

/** After connecting, allowing again or signing out: the next look asks the server afresh. */
export function forgetOwnAccount(): void {
  remembered = null;
  shut = false;
  refused = "";
}

/** The server's own words for why this account cannot be used by this member. */
export class AccountRefused extends Error {}

export function tellAccountChanged(): void {
  window.dispatchEvent(new Event(ACCOUNT_CHANGED));
}

/** The one sentence for a member whose own password ended the app's access (the ticket's words). */
export const ownPasswordSentence = () =>
  `You chose your own password for your account. Allow ${appName()} again to keep your profile and chats up to date.`;

/** Why the member's account could not be opened: what they can do about it, or `otherwise`. */
export function accountShut(otherwise: string): string {
  if (refused) return refused;
  if (!remembered || !shut) return otherwise;
  if (remembered.state === "own_password") return ownPasswordSentence();
  return `${appName()} needs your permission on this device first. Open Your account and choose Allow ${appName()}.`;
}
