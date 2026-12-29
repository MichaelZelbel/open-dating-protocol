// What a browser keeps for one person between visits: the profile wizard's drafts (the listing, the
// picture, the photos and videos) and the Together Test's hidden answers, kept result and own results. None of it
// belongs to the next person on the same browser, so it goes when an account signs out or is
// deleted, and a draft is stamped with the account that made it.
import { DRAFT_KEY, PICTURE_DRAFT_KEY } from "@/lib/draft";
import { writeMediaDraft } from "@/lib/open-dating/draft-media";
import { LEAVING_KEY } from "@/lib/open-dating/account-return";

// The Together Test's key names, written out here so this helper (loaded with the sign-in code)
// does not pull in the test's catalogue; local-leftovers.test.ts checks they are the same names.
export const TOGETHER_HIDDEN_KEY = "cherishly-together-hidden";
export const TOGETHER_KEEP_KEY = "cherishly-together-keep";
/** The results made in this browser, so its owner sees the save box (closed/together/together-mine.ts). */
export const TOGETHER_MINE_KEY = "cherishly-together-mine";
/** The unfinished Together Test's answers, kept in this tab only (closed/together/together-progress.ts). */
export const TOGETHER_PROGRESS_KEY = "cherishly-together-progress";
export const TOGETHER_PROGRESS_LINK_KEY = "cherishly-together-progress-link";
/** Who made the profile drafts: {"id": "<account id>"} or {"id": null} for a signed-out visitor. */
export const DRAFT_OWNER_KEY = "cherishly-draft-owner";
/** The login (session user id) this browser last saw signed in, to notice a different one. */
export const LAST_ACCOUNT_KEY = "cherishly-last-account";

/** What the Bluesky sign-in keeps while a person is at Bluesky, and after a join from there (closed/bluesky/bluesky.ts). */
export const BLUESKY_ATTEMPT_KEY = "cherishly-bluesky-attempt";
export const BLUESKY_JOIN_KEY = "cherishly-bluesky-join";

/** Where the sign-in library notes the dating account this browser was last allowed to open. */
export const HOME_PERMISSION_KEY = "@@atproto/oauth-client-browser(sub)";

function remove(...keys: string[]) {
  for (const key of keys) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // storage blocked: nothing was kept here
    }
  }
}

/** Removes the profile drafts (listing, picture, photos and videos) and their stamp. */
export async function clearProfileDrafts(): Promise<void> {
  remove(DRAFT_KEY, PICTURE_DRAFT_KEY, DRAFT_OWNER_KEY);
  // Not awaited: an aborted IndexedDB transaction can end with no event, and signing out must not wait for it.
  try {
    void writeMediaDraft(null).catch(() => {
      // no gallery draft store, or it is blocked: nothing was kept there
    });
  } catch {
    // indexedDB itself threw
  }
}

/** Everything this browser kept for the person who was signed in. Never throws. */
export async function clearLocalLeftovers(): Promise<void> {
  remove(
    TOGETHER_HIDDEN_KEY,
    TOGETHER_KEEP_KEY,
    TOGETHER_MINE_KEY,
    LAST_ACCOUNT_KEY,
    LEAVING_KEY,
    BLUESKY_ATTEMPT_KEY,
    BLUESKY_JOIN_KEY,
  );
  try {
    window.sessionStorage.removeItem(TOGETHER_PROGRESS_KEY);
    window.sessionStorage.removeItem(TOGETHER_PROGRESS_LINK_KEY);
  } catch {
    // storage blocked: nothing was kept here
  }
  endHomePermission();
  await clearProfileDrafts();
}

/** The permission for a dating account of their own goes back to its home, without waiting for it. */
function endHomePermission(): void {
  let did: string | null = null;
  try {
    did = window.localStorage.getItem(HOME_PERMISSION_KEY);
  } catch {
    // storage blocked: there is no permission either
  }
  if (!did) return;
  const account = did;
  void import("@/lib/open-dating/auth")
    .then(({ dropPermission }) => dropPermission(account))
    .catch(() => {
      // it also ends by itself
    });
}

/** Marks the drafts as made by this login (its session user id) (null: a visitor who is not signed in). */
export function stampDrafts(accountId: string | null): void {
  try {
    const raw = window.localStorage.getItem(DRAFT_OWNER_KEY);
    // a signed-out draft is adopted by the first account that writes to it; after that it stays that account's
    if (raw && readStamp() === accountId) return;
    window.localStorage.setItem(DRAFT_OWNER_KEY, JSON.stringify({ id: accountId }));
  } catch {
    // storage blocked: the drafts are not kept either
  }
}

function readStamp(): string | null | undefined {
  try {
    const raw = window.localStorage.getItem(DRAFT_OWNER_KEY);
    if (!raw) return undefined;
    const id = (JSON.parse(raw) as { id?: unknown }).id;
    return typeof id === "string" ? id : null;
  } catch {
    return undefined;
  }
}

/** True when the drafts were made by a different account than this one. */
export function draftsAreForeign(accountId: string | null): boolean {
  const stamp = readStamp();
  // no stamp or a signed-out stamp: made before sign-in, any account may adopt it
  if (stamp === undefined || stamp === null) return false;
  return stamp !== accountId;
}

/** Drops the drafts when another account made them. Returns true when it did. */
export async function discardForeignDrafts(accountId: string | null): Promise<boolean> {
  if (!draftsAreForeign(accountId)) return false;
  await clearProfileDrafts();
  return true;
}

/**
 * Called when the signed-in account is known. When it is a different account than the browser saw
 * before, everything of the earlier one goes. Signing in for the first time clears nothing: a
 * visitor who took the Together Test and then signs up must still be offered to keep the result.
 */
export async function noteAccount(accountId: string): Promise<void> {
  let previous: string | null = null;
  try {
    previous = window.localStorage.getItem(LAST_ACCOUNT_KEY);
  } catch {
    return;
  }
  if (previous === accountId) return;
  if (previous) await clearLocalLeftovers();
  try {
    window.localStorage.setItem(LAST_ACCOUNT_KEY, accountId);
  } catch {
    // storage blocked
  }
}
