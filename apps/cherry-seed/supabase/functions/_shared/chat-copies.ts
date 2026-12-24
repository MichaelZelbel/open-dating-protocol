/**
 * Writing chat copies into the owner's own account (Open Dating Protocol, chapter "Chats"). The
 * database keeps the list of what is still to be written (db/migrations/0105_chat_copies.sql); this
 * file writes what one claim on that list holds and says what the home confirmed.
 *
 * Used on both sides: by the server for accounts it manages (odp-managed/chat-copies.ts), and by the
 * owner's browser for the others (src/lib/open-dating/chat-copies.ts). So nothing here may need Deno,
 * a package or the browser. No message, secret or account name is ever put into an error or a log.
 */

export const CHAT_SPACE_TYPE = "com.opendatingprotocol.chatSpace";
export const CHAT_SPACE_KEY = "chats";
export const CHAT_COLLECTION = "com.opendatingprotocol.chat";
export const CHAT_MESSAGE_COLLECTION = "com.opendatingprotocol.chatMessage";
const MEMBERSPACE = "com.atproto.memberspace.policy";

type Value = Record<string, unknown>;

/**
 * One call to the owner's own home, signed in as the owner. A refusal throws an error with the home's
 * `status` and `code`; an error without a status means that the home did not answer.
 */
export type HomeCall = (path: string, params: Record<string, string>, body?: unknown) => Promise<Value>;

/** One entry of the list, as `claim_chat_copies` and `claim_my_chat_copies` give it. */
export type ChatCopy = {
  id: string;
  rev: number;
  urgent: boolean;
  renewed: boolean;
  /** The owner wrote their private note in this app: the record gets this one, or loses it when there is none. */
  noted?: boolean;
  /** Nothing but the note is to be changed (0107_earlier_chats.sql). */
  part?: boolean;
  collection: string;
  key: string;
  record: Value;
};
export type ChatClaim = { claim: string; did: string; entries: ChatCopy[] };

/** How it went with the account as a whole; what the database does with it is `settle_chat_copies`. */
export type CopyResult = "ok" | "later" | "away" | "signed_out" | "refused";
export type Written = {
  done: { id: string; rev: number }[];
  refused: string[];
  result: CopyResult;
  /** The account has no chat Space although it once had one: it is made again next time. */
  spaceGone?: boolean;
};

export const chatSpaceUri = (did: string): string => `at:space/${did}/${CHAT_SPACE_TYPE}/${CHAT_SPACE_KEY}`;

const problem = (error: unknown) => (error ?? {}) as { status?: unknown; code?: unknown };
const codeOf = (error: unknown) => problem(error).code;

export function copyFailure(error: unknown): "away" | "signed_out" | "refused" {
  const { status, code } = problem(error);
  if (status === 401 || code === "ExpiredToken" || code === "InvalidToken") return "signed_out";
  if (typeof status !== "number" || status < 400 || status >= 500 || status === 408 || status === 429) return "away";
  return "refused";
}

/**
 * Who else may read the chat Space: the backup home's client alone, or nobody. Both are the same kind
 * of policy, so changing, adding or removing the backup later is a plain change of settings for the
 * home; `com.atproto.personalspace.policy` would also mean "nobody", but going from it to a backup
 * and back makes the home migrate the Space to another kind of policy each time.
 */
export function chatPolicy(reader: string | null): Value {
  return { $type: MEMBERSPACE, publicRead: reader !== null, publicWrite: false, allowedApps: reader === null ? [] : [reader] };
}

function readsOnly(policy: unknown, reader: string | null): boolean {
  const p = policy as { $type?: unknown; publicRead?: unknown; publicWrite?: unknown; allowedApps?: unknown } | null | undefined;
  return p?.$type === MEMBERSPACE && (p.publicRead === true) === (reader !== null) && p.publicWrite !== true &&
    JSON.stringify(p.allowedApps) === JSON.stringify(reader === null ? [] : [reader]);
}

async function chatSpacePolicy(call: HomeCall, did: string): Promise<{ policy: unknown } | null> {
  try { return { policy: (await call("com.atproto.space.getSpace", { space: chatSpaceUri(did) }))["policy"] }; }
  catch (error) {
    if (codeOf(error) === "SpaceNotFound") return null;
    throw error;
  }
}

async function setChatPolicy(call: HomeCall, did: string, reader: string | null): Promise<void> {
  await call("com.atproto.space.updateSpace", {}, { space: chatSpaceUri(did), policy: chatPolicy(reader) });
  if (!readsOnly((await chatSpacePolicy(call, did))?.policy, reader)) throw new Error("The chat Space policy could not be confirmed");
}

/**
 * Makes the account's chat Space when there is none. `reader` is the backup that may read it, or null
 * for nobody, and an existing Space is brought to exactly that. Without `reader` (an account the app
 * does not manage) an existing Space keeps the policy its owner's other apps gave it.
 */
export async function openChatSpace(call: HomeCall, did: string, reader?: string | null): Promise<void> {
  let found = await chatSpacePolicy(call, did);
  if (!found) {
    await call("com.atproto.space.createSpace", {}, {
      spaceType: CHAT_SPACE_TYPE, skey: CHAT_SPACE_KEY, policy: chatPolicy(reader ?? null),
    }).catch((error: unknown) => {
      // another writer made it since the look above
      if (codeOf(error) !== "SpaceAlreadyExists") throw error;
    });
    found = await chatSpacePolicy(call, did);
    if (!found) throw new Error("The chat Space could not be made");
  }
  if (reader !== undefined && !readsOnly(found.policy, reader)) await setChatPolicy(call, did, reader);
}

/**
 * The backup changed: names its reader in a chat Space that exists already (null: nobody). With
 * `insteadOf`, only when that reader is the one named now. A Space made later gets the right reader
 * from the start.
 */
export async function giveChatsTo(call: HomeCall, did: string, reader: string | null, insteadOf?: string): Promise<void> {
  const found = await chatSpacePolicy(call, did);
  if (!found || readsOnly(found.policy, reader)) return;
  const named = (found.policy as { allowedApps?: unknown } | null | undefined)?.allowedApps;
  if (insteadOf !== undefined && !(Array.isArray(named) && named.includes(insteadOf))) return;
  await setChatPolicy(call, did, reader);
}

async function put(call: HomeCall, did: string, entry: ChatCopy, record: Value): Promise<void> {
  const answer = await call("com.atproto.space.putRecord", {}, {
    space: chatSpaceUri(did), repo: did, collection: entry.collection, rkey: entry.key, record, validate: false,
  });
  if (answer["uri"] !== `${chatSpaceUri(did)}/${did}/${entry.collection}/${entry.key}`)
    throw new Error("The home did not confirm a chat copy");
}

/**
 * A chat record is written over what stands in the account, because another app of the owner may have
 * added something there (a private note, a field this app does not know, a block).
 */
async function putChat(call: HomeCall, did: string, entry: ChatCopy, now: string): Promise<void> {
  const params = { space: chatSpaceUri(did), repo: did, collection: entry.collection, rkey: entry.key };
  const before = await call("com.atproto.space.getRecord", params).then((answer) => answer["value"] as Value | undefined, (error: unknown) => {
    if (["RecordNotFound", "RepoNotFound"].includes(String(codeOf(error)))) return undefined;
    throw error;
  });
  const ours = entry.record;
  // Blocked in another app: only a new pair of secrets, after the owner unblocked, may lift that.
  const blockStays = before?.["blocked"] === true && ours["blocked"] !== true && !entry.renewed;
  if (before && (entry.part || blockStays)) {
    if (!entry.noted) return;
    const { note: _note, ...rest } = before;
    await put(call, did, entry, { ...rest, ...("note" in ours ? { note: ours["note"] } : {}), updatedAt: now });
    return;
  }
  const { mine: _mine, peer, own, blocked, ended, ...kept } = before ?? {};
  if (entry.noted) delete kept["note"];
  const { ended: oursEnded, ...rest } = ours;
  // Whether the chat was ended is what the account says. A blocked record says ended because of the
  // block, so there it is what this app knows.
  const isEnded = before && blocked !== true && ours["blocked"] !== true ? ended === true : oursEnded === true;
  await put(call, did, entry, {
    ...(peer !== undefined && !entry.renewed ? { peer } : {}),
    // only a blocked chat has it: without the secret nothing else says whose half this was
    ...(own !== undefined && blocked === true && ours["blocked"] === true ? { own } : {}),
    ...rest,
    ...(isEnded ? { ended: true } : {}),
    ...kept,
    kind: ours["kind"],
    updatedAt: now,
  });
}

/**
 * Writes the entries of one claim in their order. Every record has a fixed key, so writing one again
 * after a lost answer changes nothing. Stops at the first sign that the home is away or the sign-in
 * no longer works. A record the home refuses is left for later and the next one is tried, but nothing
 * goes past a block that is not confirmed. `until` (as `Date.now()`) is when to stop starting new
 * writes; what is left stays on the list.
 */
export async function writeChatCopies(call: HomeCall, claim: ChatClaim, until: number): Promise<Written> {
  const written: Written = { done: [], refused: [], result: "ok" };
  for (const entry of claim.entries) {
    if (Date.now() >= until) break;
    try {
      if (entry.collection === CHAT_COLLECTION) await putChat(call, claim.did, entry, new Date().toISOString());
      else await put(call, claim.did, entry, entry.record);
      written.done.push({ id: entry.id, rev: entry.rev });
    } catch (error) {
      if (codeOf(error) === "SpaceNotFound") return { ...written, result: "away", spaceGone: true };
      const failure = copyFailure(error);
      if (failure !== "refused") return { ...written, result: failure };
      written.refused.push(entry.id);
      // a home that refuses one record after the other has something against the account
      if (entry.urgent || written.refused.length >= 3) return { ...written, result: "refused" };
    }
  }
  return written;
}
