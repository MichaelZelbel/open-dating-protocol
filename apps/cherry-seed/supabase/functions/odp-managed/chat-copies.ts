import type { SupabaseClient } from "@supabase/supabase-js";
import { pdsJson, withHome } from "../_shared/owner-spaces.ts";
import type { Home } from "../_shared/homes.ts";
import { copyFailure, openChatSpace, writeChatCopies, type ChatClaim, type HomeCall, type Written } from "../_shared/chat-copies.ts";
import { readAllChats } from "../_shared/chat-reading.ts";
import { sameSecret } from "../_shared/same-secret.ts";
import { setting } from "../_shared/settings.ts";

/**
 * The writer of chat copies for accounts Cherishly manages: takes accounts from the waiting list one
 * at a time, signs in to each account's own home, writes and reports back. Several accounts are
 * worked on beside each other, so a home that does not answer holds up only its own accounts.
 *
 * It also reads the chats of such an account when somebody came here with a chat that could be with its
 * owner: until then the two do not see each other, because one may have blocked the other in another app
 * (private.late_for in db/migrations/0107_earlier_chats.sql, which also decides whose turn it is).
 */

/** The account is busy with something else, or just moved to another home: again in a moment. */
export class TryLater extends Error {}

type Account = { user_id: string; did: string | null };
export type ChatCopyDeps<M extends Account> = {
  load: (userId: string) => Promise<M | null>;
  home: (managed: M) => Home;
  /** Signs in at the account's home (runs inside `withHome`). */
  signIn: (managed: M) => Promise<{ did: string; token: string }>;
  /** The client of the backup home that keeps this account's copy, or null without a backup. */
  reader: (managed: M) => string | null;
  /** Runs alone among everything that changes the account's Spaces; null when something else is at it. */
  alone: <T>(userId: string, run: () => Promise<T>) => Promise<T | null>;
};

/** How many accounts at once (written, and as many read), how long one run takes new ones, and how long one account may take. */
export const copyLimits = { lanes: 4, runMs: 90_000, accountMs: 60_000 };

// A home allows an account 30 sign-ins in five minutes, and a lively chat asks for a copy with every
// message, so a session is used again while this worker lives. Kept in memory only.
const sessions = new Map<string, { home: string; token: string; until: number }>();
/** The member left or deleted everything: this worker does not go on using their sign-in. */
export const forgetCopySession = (did: string): void => { sessions.delete(did); };

function tokenEnds(token: string): number {
  try {
    const part = (token.split(".")[1] ?? "").replaceAll("-", "+").replaceAll("_", "/");
    const { exp } = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, "="))) as { exp?: unknown };
    return typeof exp === "number" ? exp * 1000 : 0;
  } catch { return 0; }
}

async function ownerCall<M extends Account>(deps: ChatCopyDeps<M>, managed: M, home: Home): Promise<HomeCall> {
  const did = managed.did!;
  const open = async () => {
    const session = await deps.signIn(managed);
    if (session.did !== did) throw new Error("The session is for another account");
    const until = Math.min(tokenEnds(session.token) - 60_000, Date.now() + 30 * 60_000);
    if (until > Date.now()) sessions.set(did, { home: home.id, token: session.token, until });
    return session.token;
  };
  const kept = sessions.get(did);
  let reused = kept?.home === home.id && kept.until > Date.now();
  let token = reused ? kept!.token : await open();
  return async (path, params, body) => {
    try { return await pdsJson(path, token, params, body); }
    catch (error) {
      if (!reused || copyFailure(error) !== "signed_out") throw error;
      reused = false;
      sessions.delete(did);
      token = await open();
      return await pdsJson(path, token, params, body);
    }
  };
}

async function copyAccount<M extends Account>(admin: SupabaseClient, deps: ChatCopyDeps<M>,
  claim: ChatClaim & { user_id: string; space: string | null }): Promise<void> {
  const until = Date.now() + copyLimits.accountMs;
  let written: Written = { done: [], refused: [], result: "later" };
  let space: string | null = null;
  try {
    const managed = await deps.load(claim.user_id);
    if (!managed || managed.did !== claim.did) throw new TryLater();
    const home = deps.home(managed);
    const stateOf = (account: M) => `${home.id}|${deps.reader(account) ?? ""}`;
    await withHome(home.endpoints, async () => {
      const call = await ownerCall(deps, managed, home);
      if (claim.space !== stateOf(managed)) {
        // The first copy, or another home or backup than the last time. Alone, and with the account
        // read again, so a backup that changes at this moment is not overwritten.
        space = await deps.alone(managed.user_id, async () => {
          const latest = await deps.load(managed.user_id);
          if (!latest || latest.did !== claim.did || deps.home(latest).id !== home.id) throw new TryLater();
          await openChatSpace(call, claim.did, deps.reader(latest));
          return stateOf(latest);
        });
        if (space === null) throw new TryLater();
      }
      written = await writeChatCopies(call, claim, until);
      if (written.spaceGone) space = "";
    });
  } catch (error) {
    written.result = error instanceof TryLater ? "later" : copyFailure(error);
  }
  // the outcome alone: never what was written, for whom, or what the home said
  if (written.result !== "ok") console.warn(`Chat copies of one account wait: ${written.result}`);
  const finished = await admin.rpc("finish_chat_copies", {
    p_claim: claim.claim, p_done: written.done, p_refused: written.refused, p_result: written.result, p_space: space,
  });
  // The entries stay on the list and are written again, under the same keys, when the lease has ended.
  if (finished.error) console.error("The outcome of a chat copy could not be saved", finished.error.code);
}

/** Reads all chats of one account, and says whether it could. */
async function readAccount<M extends Account>(admin: SupabaseClient, deps: ChatCopyDeps<M>, due: { user_id: string; did: string }): Promise<void> {
  const until = Date.now() + copyLimits.accountMs;
  let read = false;
  const about = { p_user_id: due.user_id, p_did: due.did };
  try {
    const managed = await deps.load(due.user_id);
    if (!managed || managed.did !== due.did) throw new TryLater();
    const home = deps.home(managed);
    await withHome(home.endpoints, async () => {
      const call = await ownerCall(deps, managed, home);
      const inTime: HomeCall = (...request) => {
        if (Date.now() > until) throw new TryLater();
        return call(...request);
      };
      await readAllChats(inTime, due.did, async (chats) => {
        const { data, error } = await admin.rpc("bring_account_chats", { ...about, p_chats: chats });
        if (error) throw Object.assign(new Error("The chats could not be saved"), { code: error.code });
        return data;
      });
    });
    read = true;
  } catch (error) {
    console.warn(`The chats of one account could not be read: ${error instanceof TryLater ? "later" : copyFailure(error)}`);
  }
  // when this is lost, somebody asks for the account again in three minutes
  const finished = await admin.rpc("finish_chat_reading", { ...about, p_read: read });
  if (finished.error) console.error("The outcome of a chat reading could not be saved", finished.error.code);
}

/**
 * Works through the list: every account's (`userId` null), or only that member's own and their chats'
 * other sides. The accounts to be read are always all that are due: two people wait for each of them.
 */
export async function runChatCopies<M extends Account>(admin: SupabaseClient, userId: string | null, deps: ChatCopyDeps<M>): Promise<void> {
  const until = Date.now() + copyLimits.runMs;
  const lane = async () => {
    while (Date.now() < until) {
      const { data, error } = await admin.rpc("claim_chat_copies", { p_user: userId });
      if (error) { console.error("The list of chat copies could not be read", error.code); return; }
      if (!data) return;
      await copyAccount(admin, deps, data as ChatClaim & { user_id: string; space: string | null });
    }
  };
  const readers = async () => {
    while (Date.now() < until) {
      const { data, error } = await admin.rpc("claim_chat_reading");
      if (error) { console.error("Whose chats are to be read is not known", error.code); return; }
      if (!data) return;
      await readAccount(admin, deps, data as { user_id: string; did: string });
    }
  };
  await Promise.all([lane, readers].flatMap((work) => Array.from({ length: copyLimits.lanes }, work)));
}

/**
 * The operation "copy-chats". The database's job shows the shared key and works through everything; a
 * signed-in member's app calls it after sending. The answer goes out before the work starts and is
 * always the same, so it tells nobody anything about a home or about the other side.
 */
export async function answerCopyChats<M extends Account>(admin: SupabaseClient, auth: SupabaseClient, bearer: string,
  deps: ChatCopyDeps<M>, answer: (status: number, value: unknown) => Response): Promise<Response> {
  let userId: string | null = null;
  if (!(await sameSecret(bearer, setting("ODP_CHAT_COPIES_KEY")))) {
    const { data, error } = await auth.auth.getUser(bearer);
    if (error || !data.user) return answer(401, { error: "Sign-in required" });
    userId = data.user.id;
  }
  const work = runChatCopies(admin, userId, deps).catch(() => console.error("A run of chat copies stopped early"));
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: (work: Promise<unknown>) => void } }).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(work);
  else await work;
  return answer(202, { ok: true });
}
