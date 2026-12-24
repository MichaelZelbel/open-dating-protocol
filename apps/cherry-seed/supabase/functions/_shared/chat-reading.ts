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

/** At most this many pages of chats a visit, so a home that never comes to an end is left alone. The
 * database keeps 20. */
const CHAT_PAGES = 40;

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

/** One page of the account's chat Space, newest first. */
export async function recordPage(call: HomeCall, did: string, collection: string, cursor: string | null): Promise<RecordPage> {
  const answer = await call("com.atproto.space.listRecords", {
    space: chatSpaceUri(did), repo: did, collection, limit: "100", ...(cursor === null ? {} : { cursor }),
  });
  const list = answer["records"];
  // not a list of records: this is no answer, and must not pass for an account without chats
  if (!Array.isArray(list)) throw new Error("The home did not answer with records");
  const next = typeof answer["cursor"] === "string" && answer["cursor"] ? answer["cursor"] : null;
  // a home that always hands out the same page must not keep this going for ever
  return { records: (list as HomeRecord[]).slice(0, 100), next: next === cursor ? null : next };
}

/** True for the home's answer that no chat was ever written into this account. */
export const neverHadChats = (error: unknown): boolean =>
  ["SpaceNotFound", "RepoNotFound"].includes(String((error as { code?: unknown } | null)?.code));

/**
 * Hands over every `chat` record, page by page. Returns only when that was all of them (or all the
 * database would keep), or the account has none; anything that keeps it from knowing is thrown.
 */
export async function readAllChats(call: HomeCall, did: string, hand: (chats: ChatForDatabase[]) => Promise<void>): Promise<void> {
  let cursor: string | null = null;
  for (let pages = 0; pages < CHAT_PAGES; pages++) {
    let page: RecordPage;
    try { page = await recordPage(call, did, CHAT_COLLECTION, cursor); }
    catch (error) {
      if (cursor === null && neverHadChats(error)) return;
      throw error;
    }
    if (page.records.length) await hand(page.records.map(chatOf));
    if (page.next === null) return;
    cursor = page.next;
  }
}
