// A chat the member can read but not write in: one they had in another app, or one whose other side
// is not here. It never says who the other side is, or why nobody can write. SPEC.md, "Earlier chats".
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { dayOf, timeOf } from "@/components/Chat";
import { CouldNotReach } from "@/components/CouldNotReach";
import {
  noteEarlierChat,
  readEarlierChat,
  type EarlierChatRow,
  type EarlierPage,
} from "@/lib/cherishly/api";
import { bringInMyChats, useChatLook } from "@/lib/open-dating/chat-import";
import type { EarlierLine } from "@/protocol/types";

/** How long a page waits before it looks whether the chat has opened. */
const LOOK_MS = 10_000;
const NOTE_MAX = 1000;

/** Nobody's picture: a chat without a face. */
function NoFace() {
  return (
    <span className="pl-chat-avatar pl-chat-avatar-none" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor">
        <path d="M4 5h16v11H11l-5 4v-4H4z" strokeWidth="2" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

/** Who wrote a line, in the reader's words. */
const writerOf = (line: EarlierLine, me: string | undefined) =>
  line.mine
    ? line.person_id === me
      ? "You"
      : (line.person ?? "Your side")
    : line.speaker
      ? `Person ${line.speaker}`
      : "Them";

/** The time today, the day before that: the row has little room beside the name. */
const shortTime = (iso: string, now: Date) =>
  new Date(iso).toDateString() === now.toDateString() ? timeOf(iso, now) : dayOf(iso, now);

/** The second part of the list of chats. */
export function EarlierChats({ chats, now }: { chats: EarlierChatRow[]; now: Date }) {
  if (chats.length === 0) return null;
  return (
    <section className="pl-earlier" aria-labelledby="earlier-chats">
      <h2 id="earlier-chats">Earlier chats, only to read</h2>
      <ul className="pl-chatlist">
        {chats.map((c) => (
          <li key={c.id}>
            <Link
              to="/chats/$conversationId"
              params={{ conversationId: c.id }}
              className="pl-chatrow"
            >
              <NoFace />
              <span className="pl-chatrow-main">
                <span className="pl-chatrow-name">Someone from {c.app}</span>
                {c.note ? <span className="pl-chatrow-note">Your note: {c.note}</span> : null}
                <span className="pl-chatrow-last">
                  {c.last_message.mine ? "You: " : ""}
                  {c.last_message.text}
                </span>
              </span>
              <span className="pl-chatrow-side">
                <time dateTime={c.last_message.at}>{shortTime(c.last_message.at, now)}</time>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The member's own words about the chat, which only they see. */
function Note({ chatId, note, onSaved }: { chatId: string; note: string; onSaved: () => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  if (draft === null)
    return (
      <p className="pl-chatnote">
        {note ? <span>Your note: {note}</span> : null}
        <button type="button" className="pl-linkbtn" onClick={() => setDraft(note)}>
          {note ? "Change your note" : "Add a note for yourself"}
        </button>
      </p>
    );
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError("");
    const r = await noteEarlierChat(chatId, draft);
    setSaving(false);
    if (!r.ok) return setError(r.error);
    setDraft(null);
    onSaved();
  };
  return (
    <form className="pl-chatnote-form" onSubmit={(e) => void save(e)}>
      <label htmlFor="chat-note">Your note</label>
      <input
        id="chat-note"
        type="text"
        value={draft}
        maxLength={NOTE_MAX}
        placeholder="For example: from the book club"
        autoComplete="off"
        autoFocus
        onChange={(e) => setDraft(e.target.value)}
        aria-describedby="chat-note-hint chat-note-error"
      />
      <p id="chat-note-hint" className="pl-fine">
        The other person never sees it. It is kept with your chats in your own account.
      </p>
      <div className="pl-row">
        <button type="submit" className="pl-btn pl-btn-ink pl-btn-sm" disabled={saving}>
          Save
        </button>
        <button
          type="button"
          className="pl-btn pl-btn-ghost pl-btn-sm"
          onClick={() => setDraft(null)}
        >
          Cancel
        </button>
      </div>
      <p id="chat-note-error" className="pl-error" role="alert">
        {error}
      </p>
    </form>
  );
}

export function EarlierChatPage({
  chatId,
  me,
  now,
}: {
  chatId: string;
  me: string | undefined;
  now: Date;
}) {
  const navigate = useNavigate();
  const [page, setPage] = useState<EarlierPage | null>(null);
  const [older, setOlder] = useState<EarlierLine[]>([]);
  const [more, setMore] = useState(false);
  const [missing, setMissing] = useState("");
  const [unreachable, setUnreachable] = useState(false);
  const [error, setError] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const alive = useRef(true);
  const first = useRef(true);

  const load = useCallback(async () => {
    const r = await readEarlierChat(chatId);
    if (!alive.current) return;
    setUnreachable(!r.ok && r.code === "network" && first.current);
    if (!r.ok)
      return setMissing((known) => (first.current && r.code !== "network" ? r.error : known));
    // both are here now: the same chat, with a name and a box to write in
    if ("opened_as" in r)
      return void navigate({
        to: "/chats/$conversationId",
        params: { conversationId: r.opened_as },
        replace: true,
      });
    if (first.current) setMore(r.messages.length >= 50);
    first.current = false;
    setMissing("");
    setPage({ conversation: r.conversation, messages: r.messages });
  }, [chatId, navigate]);

  useEffect(() => {
    alive.current = true;
    bringInMyChats();
    void load();
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, LOOK_MS);
    return () => {
      alive.current = false;
      window.clearInterval(t);
    };
  }, [load]);

  // the account was just read: when that opened this chat, it opens here at once
  const { times } = useChatLook();
  const shown = useRef(times);
  useEffect(() => {
    if (times === shown.current) return;
    shown.current = times;
    void load();
  }, [times, load]);

  // the newest lines are in view first
  const ready = page !== null;
  useLayoutEffect(() => {
    const el = list.current;
    if (ready && el) el.scrollTop = el.scrollHeight;
  }, [ready]);

  const newest = page?.messages ?? [];
  const known = new Set(newest.map((m) => m.id));
  const lines = [...older.filter((m) => !known.has(m.id)), ...newest];

  const showOlder = async () => {
    const top = lines[0];
    if (!top) return;
    const r = await readEarlierChat(chatId, { before: top.id });
    if (!alive.current) return;
    if (!r.ok) return setError(r.error);
    if ("opened_as" in r) return void load();
    setError("");
    setMore(r.messages.length >= 50);
    setOlder([...r.messages, ...lines]);
  };

  if (unreachable && !missing)
    return (
      <main id="main" className="pl-page">
        <CouldNotReach retry={load} />
      </main>
    );
  if (missing)
    return (
      <main id="main" className="pl-page">
        <div className="pl-empty">
          <h1>This chat is not here.</h1>
          <p>{missing}</p>
          <Link to="/chats" className="pl-btn pl-btn-ink">
            Back to your chats
          </Link>
        </div>
      </main>
    );
  if (!page)
    return (
      <main id="main" className="pl-page">
        <div className="pl-loading" aria-busy="true">
          <p>Opening the chat&hellip;</p>
        </div>
      </main>
    );
  const { conversation } = page;
  const began = dayOf(conversation.created_at);
  const ended = dayOf(newest.at(-1)?.at ?? conversation.created_at);

  return (
    <main id="main" className="pl-page pl-chatpage">
      <p className="pl-back">
        <Link to="/chats">All chats</Link>
      </p>
      <header className="pl-chathead">
        <NoFace />
        <div>
          <h1>Someone from {conversation.app}</h1>
          <p className="pl-fine">{began === ended ? began : `${began} to ${ended}`}</p>
        </div>
      </header>
      <Note chatId={chatId} note={conversation.note ?? ""} onSaved={() => void load()} />

      <section className="pl-chatbox" aria-label={`Chat with someone from ${conversation.app}`}>
        {/* nothing in it can be reached with the keyboard, so the list itself can: to scroll it */}
        <ol className="pl-messages" ref={list} tabIndex={0} aria-label="Messages">
          {more ? (
            <li className="pl-msg-more">
              <button
                type="button"
                className="pl-btn pl-btn-ghost pl-btn-sm"
                onClick={() => void showOlder()}
              >
                Show older messages
              </button>
            </li>
          ) : null}
          {lines.map((m) => (
            <li key={m.id} className={`pl-msg ${m.mine ? "is-mine" : "is-theirs"}`}>
              <p className="pl-msg-text">{m.text}</p>
              <p className="pl-msg-meta">
                <span>{writerOf(m, me)}</span>
                {m.via === "assistant" ? <span className="pl-via">via assistant</span> : null}
                <time dateTime={m.at}>{timeOf(m.at, now)}</time>
              </p>
            </li>
          ))}
        </ol>
        {error ? (
          <p className="pl-error" role="alert">
            {error}
          </p>
        ) : null}
        <p className="pl-chat-closed">
          You can read this chat. If this person comes here too, you can write to each other again.
        </p>
      </section>
    </main>
  );
}
