/**
 * Reading the `chat` records of an account (Open Dating Protocol, chapter "Chats"), all of them, so
 * that the database can tell who the owner blocked in another app (db/migrations/0107_earlier_chats.sql).
 *
 * Used on both sides, as chat-copies.ts: by the owner's browser, and by the server for accounts it
 * manages. So nothing here may need Deno, a package or the browser, and nothing is ever logged.
 */
import { CHAT_COLLECTION, chatSpaceUri, type HomeCall } from "./chat-copies.ts";

export type HomeRecord = { rkey?: unknown; value?: unknown };
export type RecordPage = { records: HomeRecord[]; next: string | null };

/** At most this many pages of chats a visit. An incomplete read never clears a block check. */
const CHAT_PAGES = 40;
const PAGE_SIZE = 100;

/** Text a database can hold: no NUL and no half of a character; what is far too long is cut. */
export const recordText = (value: unknown): string | undefined =>
  typeof value === "string"
    ? value.slice(0, 5000).replaceAll("\u0000", "").replace(/\p{Cs}/gu, "")
    : undefined;

export const recordFields = (record: HomeRecord): Record<string, unknown> =>
  record.value !== null && typeof record.value === "object" ? record.value as Record<string, unknown> : {};

function chatOf(record: HomeRecord) {
  const v = recordFields(record);
  return {
    key: recordText(record.rkey),
    createdAt: recordText(v["createdAt"]),
    app: recordText(v["app"]),
    kind: recordText(v["kind"]),
    ended: v["ended"] === true,
    blocked: v["blocked"] === true,
    note: recordText(v["note"]),
    mine: recordText(v["mine"]),
    peer: recordText(v["peer"]),
    own: recordText(v["own"]),
  };
}
export type ChatForDatabase = ReturnType<typeof chatOf>;
export type ChatImportResult = { safetyPending?: boolean };

/** Reads pages of one collection, newest first, rejecting an incomplete or repeating sequence. */
export function recordReader(call: HomeCall, did: string, collection: string) {
  const seen = new Set<string>();
  return async (cursor: string | null): Promise<RecordPage> => {
    if (cursor === null) seen.clear();
    else seen.add(cursor);
    const answer = await call("com.atproto.space.listRecords", {
      space: chatSpaceUri(did), repo: did, collection, limit: String(PAGE_SIZE), ...(cursor === null ? {} : { cursor }),
    });
    const list = answer["records"];
    if (!Array.isArray(list) || list.length > PAGE_SIZE) throw new Error("The home did not answer with a valid record page");
    const next = answer["cursor"];
    if (next === undefined) return { records: list as HomeRecord[], next: null };
    if (typeof next !== "string" || !next || seen.has(next)) throw new Error("The home did not advance to the next record page");
    return { records: list as HomeRecord[], next };
  };
}

/** True for the home's answer that no chat was ever written into this account. */
export const neverHadChats = (error: unknown): boolean =>
  ["SpaceNotFound", "RepoNotFound"].includes(String((error as { code?: unknown } | null)?.code));

/**
 * Hands over every `chat` record, page by page. Returns only at the end of the list or when the
 * account has no chats.
 */
export async function readAllChats(call: HomeCall, did: string, hand: (chats: ChatForDatabase[]) => Promise<ChatImportResult | null>): Promise<void> {
  const read = recordReader(call, did, CHAT_COLLECTION);
  let cursor: string | null = null;
  for (let pages = 0; pages < CHAT_PAGES; pages++) {
    let page: RecordPage;
    try { page = await read(cursor); }
    catch (error) {
      if (cursor === null && neverHadChats(error)) return;
      throw error;
    }
    if (page.records.length && (await hand(page.records.map(chatOf)))?.safetyPending) {
      throw new Error("Some chat safety information could not be saved");
    }
    if (page.next === null) return;
    cursor = page.next;
  }
  throw new Error("The home did not finish listing its chats");
}
