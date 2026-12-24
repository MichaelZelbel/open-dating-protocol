// Every chat is also kept in the member's own account (SPEC.md, "Chats in the member's own account").
// The database keeps the list of what is still to be written. For accounts this app manages its
// server writes; this file asks it to come at once instead of within a minute. For an account the
// app does not manage (or can no longer sign in to), only its owner can write, so their browser does
// it here while the app is open.
import {
  copyFailure,
  openChatSpace,
  writeChatCopies,
  type ChatClaim,
  type HomeCall,
  type Written,
} from "../../../supabase/functions/_shared/chat-copies";
import { db } from "@/lib/cherishly/client";
import { LAB_ENABLED, restoreSpace } from "./auth";
import { SpaceError, type SpaceTransport } from "./space";

const EVERY = 60_000;
/** How long one round takes new entries. Well under the lease (three minutes) of a claim. */
const ROUND = 60_000;

const homeCall =
  (request: SpaceTransport): HomeCall =>
  async (path, params, body) => {
    const query = new URLSearchParams(params).toString();
    const response = await request(`/xrpc/${path}${query && `?${query}`}`, {
      signal: AbortSignal.timeout(20_000),
      ...(body === undefined
        ? { method: "GET" }
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
    const value = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok)
      throw new SpaceError(response.status, String(value["error"]), "The home refused a chat copy");
    return value;
  };

/**
 * One round: writes what waits for the signed-in person's own account. False when there is nothing
 * for this browser to do, now or later: the server writes for this account, there is no account, or
 * this browser has no permission from it.
 */
async function copyOwnChats(): Promise<boolean> {
  const { data: waiting, error } = await db().rpc("my_chat_copies_waiting");
  // a database that does not have the function yet
  if (error) return error.code !== "PGRST202";
  if (waiting !== true) return waiting === false;
  const connection = await restoreSpace();
  if (!connection || connection.managed) return false;
  const call = homeCall(connection.request);
  const until = Date.now() + ROUND;
  let opened = false;
  while (Date.now() < until) {
    const claimed = await db().rpc("claim_my_chat_copies");
    const claim = claimed.data as ChatClaim | null;
    if (claimed.error || !claim) break;
    let written: Written = { done: [], refused: [], result: "later" };
    if (claim.did === connection.did) {
      try {
        // the owner's other apps may have given this Space its policy: that one stays
        if (!opened) await openChatSpace(call, claim.did);
        opened = true;
        written = await writeChatCopies(call, claim, until);
      } catch (error) {
        written.result = copyFailure(error);
      }
    }
    await db().rpc("finish_my_chat_copies", {
      p_claim: claim.claim,
      p_done: written.done,
      p_refused: written.refused,
      p_result: written.result,
    });
    if (written.result !== "ok") break;
  }
  return true;
}

let look: (() => void) | null = null;

/** While the app is open: a round now, and one a minute while it is on screen. Returns how to stop. */
export function keepChatCopies(): () => void {
  if (LAB_ENABLED) return () => undefined;
  let running = false;
  const round = () => {
    if (running) return;
    running = true;
    // Nobody waits for this and nobody is told: what could not be written stays on the list.
    void copyOwnChats()
      .catch(() => true)
      .then((more) => {
        running = false;
        if (!more) stop();
      });
  };
  const timer = window.setInterval(() => {
    if (document.visibilityState === "visible") round();
  }, EVERY);
  const stop = () => {
    window.clearInterval(timer);
    if (look === round) look = null;
  };
  look = round;
  round();
  return stop;
}

/**
 * Something new is waiting (a message was sent, a chat opened or was blocked): have it written now,
 * for both sides. Never waited for: the message has arrived already, and what fails here is written
 * within a minute or when the home is back.
 */
export function copyChatsSoon(): void {
  if (LAB_ENABLED) return;
  void (async () =>
    db().functions.invoke("odp-managed", { body: { operation: "copy-chats" } }))().catch(
    () => undefined,
  );
  look?.();
}
