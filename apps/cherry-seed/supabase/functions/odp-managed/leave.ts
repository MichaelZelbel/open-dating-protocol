import type { SupabaseClient } from "@supabase/supabase-js";
import { chatSpaceUri } from "../_shared/chat-copies.ts";
import { HomeBusy, homeFetch } from "../_shared/home-fetch.ts";
import { HomeRefusal } from "../_shared/own-account.ts";
import { canonicalPolicy, currentHome, ownerSpaceUri, pdsJson, setSpacePolicy, SpaceRequestError } from "../_shared/owner-spaces.ts";
import { isStandbyClient } from "./standby.ts";

/**
 * Leaving Cherishly, and deleting everything (issue #333): what is done at the member's home. The
 * order and the leases are in index.ts, the part of the database in db/migrations/0108_leave_or_delete.sql.
 * Every step here may be done again: a deletion that stopped halfway goes on where it was.
 */

/** Where the member stands (public.leaving_of_member). */
export type Leaving = {
  /** nobody else with a login is in the profile */
  alone: boolean;
  /** whose the account of the profile is; null: the profile has none */
  account: "managed" | "own" | "own_password" | "someone_else" | null;
  /** how many copies of chats are not in the account yet */
  waiting: number;
};

/** Stops before anything irreversible, or in the middle of it; the browser has the words for each code. */
export class NotYet extends Error {
  constructor(public code: string, message: string) { super(message); }
}

export async function leavingOf(admin: SupabaseClient, userId: string): Promise<Leaving> {
  const { data, error } = await admin.rpc("leaving_of_member", { p_user: userId });
  if (error || !data) throw new Error("Where the member stands could not be read");
  return data as Leaving;
}

/** No writer of chat copies makes the chat Space again while everything is deleted. */
export async function holdCopies(admin: SupabaseClient, userId: string): Promise<void> {
  const { data, error } = await admin.rpc("hold_chat_copies", { p_user: userId });
  if (error) throw new Error("The chat copies could not be stopped");
  if (data !== true) throw new NotYet("try_again", "Your chats are being copied right now. Try again in a minute.");
}

type HomeSession = { token: string; email: string; emailConfirmed: boolean };

/** Another address for the account at its home; a home asks for no proof while the old one is unconfirmed. */
export async function setHomeEmail(token: string, email: string): Promise<void> {
  const response = await homeFetch(`${currentHome().pdsUrl}/xrpc/com.atproto.server.updateEmail`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ email }), redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({})) as { error?: unknown };
    // never the home's own sentence: it names the address
    throw new HomeRefusal(response.status, typeof error === "string" ? error : "", "email change");
  }
  await response.body?.cancel();
}

/**
 * The address the home sends its sign-in code to. An address its owner confirmed there is right.
 * Otherwise it is the one they sign in to Cherishly with, and the home gets it when it has another.
 */
export async function emailAtHome(admin: SupabaseClient, userId: string, session: HomeSession):
Promise<{ email: string } | { reason: "no_email" | "address_taken" }> {
  if (session.email && session.emailConfirmed) return { email: session.email };
  const { data, error } = await admin.rpc("backup_email", { p_user: userId, p_unsent_at: null });
  if (error) throw new Error("The member's address could not be read");
  if (typeof data !== "string" || !data) return { reason: "no_email" };
  if (session.email.toLowerCase() !== data.toLowerCase()) {
    try { await setHomeEmail(session.token, data); }
    catch (refusal) {
      if (refusal instanceof HomeRefusal && refusal.status === 400) return { reason: "address_taken" };
      throw refusal;
    }
  }
  return { email: data };
}

const isGone = (error: unknown) =>
  error instanceof SpaceRequestError && ["SpaceNotFound", "RepoNotFound"].includes(error.code);

/** Who may show the profile now, as the home says it; null when there is no profile Space. */
export async function allowedApps(did: string, token: string): Promise<{ policy: Record<string, unknown>; apps: string[] } | null> {
  try {
    const { policy } = await pdsJson("com.atproto.space.getSpace", token, { space: ownerSpaceUri(did) }) as { policy?: Record<string, unknown> };
    if (!policy) throw new Error("The home named no permissions for the profile");
    const apps = Array.isArray(policy.allowedApps) ? policy.allowedApps.filter((app): app is string => typeof app === "string") : [];
    return { policy, apps };
  } catch (error) {
    if (isGone(error)) return null;
    throw error;
  }
}

/** The dating apps other than this one; a backup home's reader is no app. */
export const otherApps = (apps: readonly string[], ours: readonly string[]) =>
  apps.filter((app) => !ours.includes(app) && !isStandbyClient(app));

/** Takes this app off the list of apps that may show the profile. Returns the other apps, which stay on it. */
export async function leaveSharingList(did: string, token: string, ours: readonly string[]): Promise<string[]> {
  const found = await allowedApps(did, token);
  if (!found) return [];
  const rest = found.apps.filter((app) => !ours.includes(app));
  if (rest.length < found.apps.length) {
    await pdsJson("com.atproto.space.updateSpace", token, {}, { space: ownerSpaceUri(did), policy: { ...found.policy, allowedApps: rest } });
    if ((await allowedApps(did, token))?.apps.some((app) => ours.includes(app)))
      throw new Error("The home still names this app on the sharing list");
  }
  return otherApps(rest, ours);
}

/**
 * Somebody left, the last step failed, and they stayed: this app goes on the list again when they use
 * their profile. Not in the minutes after it was taken off, when leaving may still be under way.
 */
export async function backOnSharingList(did: string, token: string, link: { active?: boolean; last_seen_at?: string } | null): Promise<void> {
  if (link?.active !== false || !(Date.parse(link.last_seen_at ?? "") < Date.now() - 5 * 60_000)) return;
  const found = await allowedApps(did, token);
  if (found && !found.apps.includes(currentHome().clientId))
    await setSpacePolicy(did, token, canonicalPolicy([...found.apps, currentHome().clientId]));
}

/** Everything of the profile in the member's own Space: other apps stop reading first, then the records go. */
export async function emptyProfileSpace(did: string, token: string): Promise<void> {
  try {
    await setSpacePolicy(did, token, canonicalPolicy());
    await pdsJson("com.atproto.space.clearRecords", token, {}, { space: ownerSpaceUri(did), repo: did });
  } catch (error) { if (!isGone(error)) throw error; }
}

/** What is left of the member in the home's shared Space, which must be empty before a withdrawal. */
export async function emptySharedSpace(did: string, token: string): Promise<void> {
  await pdsJson("com.atproto.space.clearRecords", token, {}, { space: currentHome().sharedSpace, repo: did });
}

export async function deleteChatSpace(did: string, token: string): Promise<void> {
  await pdsJson("com.atproto.space.deleteSpace", token, {}, { space: chatSpaceUri(did) })
    .catch((error: unknown) => { if (!isGone(error)) throw error; });
}

/** An address nobody can read, in the place of a member's. */
const nobodysAddress = (did: string) => `${did.split(":").pop()!.toLowerCase()}@deleted.${new URL(currentHome().pdsUrl).hostname}`;

/**
 * Somebody leaves an account that goes on with another person, whose address it gets: whoever left can no
 * longer ask for a sign-in code. An address that has another account at this home already is not taken.
 */
export async function passOnHomeEmail(did: string, token: string, email: string): Promise<void> {
  try { await setHomeEmail(token, email); }
  catch (error) {
    if (!(error instanceof HomeRefusal && error.status === 400)) throw error;
    await setHomeEmail(token, nobodysAddress(did));
  }
}

/** What the log says about a home that did not do what it was asked. */
const reason = (error: unknown) => error instanceof HomeRefusal || error instanceof HomeBusy ? error.status : "no answer";

/**
 * The home forgets the member's address when nothing is left in the account, so that it can be used for
 * a new one. Best effort: the account is empty.
 */
export async function forgetHomeEmail(did: string, token: string): Promise<void> {
  await setHomeEmail(token, nobodysAddress(did))
    .catch((error: unknown) => console.warn(`The home kept the address of an emptied account (${reason(error)})`));
}

/** Ends this app's sign-in at the home. Its password goes with the login; what is left runs out by itself. */
export async function endHomeSession(refresh: string): Promise<void> {
  if (!refresh) return;
  await homeFetch(`${currentHome().pdsUrl}/xrpc/com.atproto.server.deleteSession`, {
    method: "POST", headers: { authorization: `Bearer ${refresh}` }, redirect: "error", signal: AbortSignal.timeout(10_000),
  }).then(async (response) => {
    await response.body?.cancel();
    if (!response.ok) console.warn(`The home did not end the sign-in (${response.status})`);
  }, (error: unknown) => console.warn(`The home did not end the sign-in (${reason(error)})`));
}
