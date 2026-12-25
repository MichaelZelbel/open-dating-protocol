// A member's chats from other apps (SPEC.md, "Earlier chats"). While a member with an account of
// theirs here has the app open, their browser reads their own chat Space and hands the records to the
// database, in pieces and newest first. The database checks everything again, keeps what is new and
// decides alone which chats open (db/migrations/0107_earlier_chats.sql). What was not read now is read
// the next time. Until all chats of an account that came from outside were read once, the database
// shows its profile to nobody, so that a block made in another app holds from the first moment; the
// app asks for this again and again then (state/demo.tsx), and says how it stands (`useChatLook`).
import { useSyncExternalStore } from "react";
import {
  CHAT_MESSAGE_COLLECTION,
  type HomeCall,
} from "../../../supabase/functions/_shared/chat-copies";
import {
  readAllChats,
  recordFields,
  recordReader,
  recordText as text,
  type ChatImportResult,
  type HomeRecord,
  type RecordPage,
} from "../../../supabase/functions/_shared/chat-reading";
import { db } from "@/lib/cherishly/client";
import { homeCall } from "./account-space";
import { LAB_ENABLED, restoreSpace } from "./auth";
import { SpaceError, type SpaceTransport } from "./space";

/** What `my_chat_reading` says: how far this account was read, or that all of it is due. */
type Reading = { did: string; newest: string | null; rest: string | null; whole: boolean };

/** How the last look at the member's account ended. `shut`: this browser holds no permission for it.
 * `unlinked`: the profile here is not linked to an account (or there is none at all). */
export type LookEnd = "read" | "away" | "shut" | "unlinked";
/** `reading`: a look goes on: first it is `asked` whether there is an account to read, then that
 * `account` is read. `times`: goes up when there may be something new to show. */
export type ChatLook = {
  reading: false | "asked" | "account";
  end: LookEnd | null;
  times: number;
};

const AGAIN_AFTER = 30_000;
/** At most this many pages of messages a visit, so a home that never comes to an end is left alone.
 * The database keeps 2,000. */
const MESSAGE_PAGES = 2500;
/** Lower than any key a record can have: "read to the bottom, and there was nothing". */
const LOWEST_KEY = "2222222222222";
const KEY = /^[2-7a-j][2-7a-z]{12}$/;

/** Something here is not as it should be: stop, and look again another time. */
class Stop extends Error {}

function messageOf(record: HomeRecord) {
  const v = recordFields(record);
  return {
    key: text(record.rkey),
    chat: text(v["chat"]),
    mine: typeof v["mine"] === "boolean" ? v["mine"] : undefined,
    person: text(v["person"]),
    speaker: Number.isInteger(v["speaker"]) ? v["speaker"] : undefined,
    text: text(v["text"]),
    createdAt: text(v["createdAt"]),
    via: text(v["via"]),
  };
}

async function tell<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db().rpc(fn, args);
  if (error) throw new Stop();
  return data as T;
}

const callOf =
  (request: SpaceTransport): HomeCall =>
  (path, params) =>
    homeCall((at, init) => request(at, { ...init, signal: AbortSignal.timeout(20_000) }), path, {
      query: params,
    });

const keysOf = (page: RecordPage) =>
  page.records.map((r) => r.rkey).filter((k): k is string => typeof k === "string" && KEY.test(k));

/**
 * The messages, newest first. What was read without a gap is remembered in the database with every
 * page (`newest` and, below it, `rest`), so an import that is interrupted goes on where it stopped.
 */
async function readMessages(call: HomeCall, reading: Reading): Promise<void> {
  const { did } = reading;
  const hand = async (page: RecordPage, mark: object | null) =>
    (
      await tell<{ room: boolean }>("bring_chat_messages", {
        p_did: did,
        p_messages: page.records.map(messageOf),
        p_mark: mark,
      })
    ).room;
  const nothing: RecordPage = { records: [], next: null };
  let readPage = recordReader(call, did, CHAT_MESSAGE_COLLECTION);
  let pages = 0;
  const read = (cursor: string | null) => {
    if (++pages > MESSAGE_PAGES) throw new Stop();
    return readPage(cursor);
  };

  let newest = reading.newest ?? LOWEST_KEY;
  let rest = reading.rest;
  if (!reading.whole) {
    // what came since the last time: down to where that began
    let cursor: string | null = null;
    let top: string | undefined;
    for (;;) {
      const page: RecordPage = await read(cursor);
      const keys = keysOf(page);
      top ??= keys[0];
      const reached = page.next === null || keys.some((key) => key <= newest);
      const mark = reached ? { newest: top ?? newest, rest, whole: false } : null;
      if (!(await hand(page, mark))) {
        await hand(nothing, { newest: top ?? newest, rest: null, whole: true });
        return;
      }
      if (reached) break;
      cursor = page.next;
    }
    newest = top ?? newest;
    if (rest === null) return;
  } else rest = null;

  // everything, or what an earlier time did not get to
  readPage = recordReader(call, did, CHAT_MESSAGE_COLLECTION);
  let fromTop = reading.whole;
  for (;;) {
    let page: RecordPage;
    try {
      page = await read(rest);
    } catch (error) {
      // the place to go on from belongs to a home this account has left, or to a record that is gone
      if (fromTop || !(error instanceof SpaceError) || error.status !== 400) throw error;
      fromTop = true;
      rest = null;
      continue;
    }
    if (fromTop && rest === null) newest = keysOf(page)[0] ?? LOWEST_KEY;
    rest = page.next;
    const room = await hand(page, { newest, rest, whole: true });
    if (!room && rest !== null) await hand(nothing, { newest, rest: null, whole: true });
    if (!room || rest === null) return;
  }
}

async function bringIn(): Promise<LookEnd> {
  const { data, error } = await db().rpc("my_chat_reading");
  if (error) throw new Stop();
  const account = data as Reading | null;
  // no account of their own here (a partner in a couple, too)
  if (!account) return "unlinked";
  const { did } = account;
  const connection = await restoreSpace({ makeAccount: false });
  if (!connection || connection.did !== did) return "shut";
  tellPages({ reading: "account" });
  const call = callOf(connection.request);
  await readAllChats(call, did, (chats) =>
    tell<ChatImportResult>("bring_chats", { p_did: did, p_chats: chats }),
  );
  // That was all of them, or there are none: from now on every block counts and the profile may show.
  // What fits is found before a long history is read, too.
  await tell("connect_my_chats", { p_did: did, p_read: true });
  tellPages({ end: "read", times: now.times + 1 });
  // asked again: a chat that was not here before can have lines below where the last reading began
  const reading = await tell<Reading | null>("my_chat_reading", {});
  if (reading?.did !== did) return "read";
  try {
    await readMessages(call, reading);
    await tell("connect_my_chats", { p_did: did });
  } catch {
    // the chats were read, and that is what others wait for; the messages follow another time
  }
  return "read";
}

let running = false;
let lastLook = Number.NEGATIVE_INFINITY;
const NOT_YET: ChatLook = { reading: false, end: null, times: 0 };
let now = NOT_YET;
const listeners = new Set<() => void>();

function tellPages(next: Partial<ChatLook>): void {
  now = { ...now, ...next };
  for (const listener of listeners) listener();
}

/** How the look at the member's own account stands. A page that shows chats loads them again when
 * `times` changes. */
export const useChatLook = (): ChatLook =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => now,
    () => NOT_YET,
  );

/**
 * The app (`atOnce`: someone signed in, or their profile waits for this, so the pause does not count),
 * the list of chats or a chat was opened: look for chats and messages from other apps.
 */
export function bringInMyChats(atOnce = false): void {
  if (LAB_ENABLED || running || (!atOnce && Date.now() - lastLook < AGAIN_AFTER)) return;
  running = true;
  tellPages({ reading: "asked" });
  void bringIn()
    .catch((): LookEnd => "away")
    .then((end) => {
      running = false;
      lastLook = Date.now();
      tellPages({ reading: false, end, times: now.times + 1 });
    });
}
