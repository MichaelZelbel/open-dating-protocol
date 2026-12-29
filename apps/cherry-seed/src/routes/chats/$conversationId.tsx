import { appName } from "@/config/settings";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChatAvatar, MessageText, timeOf } from "@/components/Chat";
import { CouldNotReach } from "@/components/CouldNotReach";
import { EarlierChatPage } from "@/components/EarlierChat";
import { SafetyActions } from "@/components/SafetyActions";
import { useTouch } from "@/components/touch";
import { markRead, readMessages, sendMessage } from "@/lib/cherishly/api";
import { bringInMyChats } from "@/lib/open-dating/chat-import";
import { LIKE_KIND_LABEL } from "@/protocol/matching";
import {
  FICTIONAL_SAMPLE_REFUSAL,
  isEarlierChat,
  MADE_UP_NOTICE,
  MESSAGE_MAX,
} from "@/protocol/rules";
import type { ConversationView, MessageView } from "@/protocol/types";
import { useDemo, useRequireSignIn } from "@/state/demo";
import { StillLoading } from "@/components/StillLoading";

export const Route = createFileRoute("/chats/$conversationId")({
  head: () => ({
    meta: [
      { title: `Chat | ${appName()}` },
      { name: "description", content: "A conversation between two profiles." },
    ],
  }),
  component: ChatPage,
});

const POLL_MS = 3000;

export function ChatPage() {
  const { conversationId } = Route.useParams();
  const { me, now } = useDemo();
  const allowed = useRequireSignIn();
  if (!allowed || !me)
    return (
      <main id="main" className="pl-page">
        <StillLoading>Opening the chat&hellip;</StillLoading>
      </main>
    );
  const key = `${me.person_id}:${conversationId}`;
  return isEarlierChat(conversationId) ? (
    <EarlierChatPage key={key} chatId={conversationId} me={me.person_id} now={now} />
  ) : (
    <Conversation key={key} />
  );
}

/**
 * What stands between the messages of a chat that has lines from another app: above the first line of
 * each app where it began, and where both can write again since when. By the place of the message
 * below it; `messages.length` is the end.
 */
function cutsOf(messages: MessageView[], joinedAt: string | undefined, more: boolean) {
  const cuts = new Map<number, string>();
  const here = appName();
  messages.forEach((m, i) => {
    const from = m.from ?? here;
    const before = i === 0 ? here : (messages[i - 1]?.from ?? here);
    if (from !== before) cuts.set(i, `From ${from}`);
  });
  if (joinedAt) {
    const since = Date.parse(joinedAt);
    const i = messages.findIndex((m) => !m.from && Date.parse(m.at) >= since);
    // when it is above what is shown so far, it comes with the older messages
    if (i !== 0 || !more)
      cuts.set(i < 0 ? messages.length : i, `Now on ${here}. You can write to each other again.`);
  }
  return cuts;
}

// One conversation. New messages arrive by asking the database every few seconds for those after
// the last one shown, while the page is visible; the profile reads them as they come.
export function Conversation() {
  const { conversationId } = Route.useParams();
  const { me, now, notify } = useDemo();
  const allowed = useRequireSignIn();
  const [conv, setConv] = useState<ConversationView | null>(null);
  const [messages, setMessages] = useState<MessageView[]>([]);
  const [missing, setMissing] = useState("");
  // the connection was lost before the first page came: the chat may well be there
  const [unreachable, setUnreachable] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [more, setMore] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const last = useRef<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const stick = useRef(true);
  /** which state of the older history is on screen */
  const history = useRef<number | undefined>(undefined);
  // A read already in flight cannot put an older, writable chat back on screen after a refusal.
  const closeVersion = useRef(0);
  const alive = useRef(true);
  const touch = useTouch();

  const closeUnavailableChat = useCallback(() => {
    closeVersion.current += 1;
    setUnavailable(true);
    setConv(null);
    setMessages([]);
    setText("");
  }, []);

  // `moveMarker` is true only for what the database returned in order (the first page and the
  // poll): a message I just sent shows in the list but must not move the marker past one the other
  // person sent a moment before, or the next poll would skip it.
  const adopt = useCallback((add: MessageView[], where: "end" | "start", moveMarker = false) => {
    if (add.length === 0) return;
    setMessages((old) => {
      const seen = new Set(old.map((m) => m.id));
      const fresh = add.filter((m) => !seen.has(m.id));
      const next = where === "end" ? [...old, ...fresh] : [...fresh, ...old];
      return next.sort((a, b) => a.seq - b.seq);
    });
    if (where === "end" && moveMarker) last.current = add[add.length - 1]?.id ?? last.current;
  }, []);

  const showNewest = useCallback(
    (r: { conversation: ConversationView; messages: MessageView[] }) => {
      setConv(r.conversation);
      history.current = r.conversation.history;
      setMore(r.messages.length >= 50);
      last.current = r.messages.at(-1)?.id ?? null;
      setMessages(r.messages);
      void markRead(conversationId);
    },
    [conversationId],
  );

  // first page
  const open = useCallback(async () => {
    const r = await readMessages(conversationId, { limit: 50 });
    if (!alive.current) return;
    setUnreachable(!r.ok && r.code === "network");
    if (r.ok) showNewest(r);
    else if (r.code === "not_found") closeUnavailableChat();
    else if (r.code !== "network") setMissing(r.error);
  }, [conversationId, showNewest, closeUnavailableChat]);
  useEffect(() => {
    if (!allowed) return;
    alive.current = true;
    bringInMyChats();
    void open();
    return () => {
      alive.current = false;
    };
  }, [allowed, open]);

  // what is new, every few seconds while visible, and once right after a send
  const loaded = conv !== null;
  const poll = useCallback(async () => {
    if (document.visibilityState !== "visible") return;
    const version = closeVersion.current;
    const r = await readMessages(conversationId, last.current ? { after: last.current } : {});
    if (version !== closeVersion.current) return;
    if (!r.ok) {
      if (r.code === "not_found") closeUnavailableChat();
      return;
    }
    if (r.conversation.history !== history.current) {
      // lines from another app came in, among those shown already: read the page again
      const again = await readMessages(conversationId, { limit: 50 });
      if (version !== closeVersion.current) return;
      if (again.ok) showNewest(again);
      else if (again.code === "not_found") closeUnavailableChat();
      return;
    }
    setConv(r.conversation);
    if (r.messages.length) {
      adopt(r.messages, "end", true);
      if (r.messages.some((m) => !m.mine)) void markRead(conversationId);
    }
  }, [conversationId, adopt, showNewest, closeUnavailableChat]);
  useEffect(() => {
    if (!allowed || !loaded) return;
    const t = window.setInterval(() => void poll(), POLL_MS);
    const onVisible = () => void poll();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      closeVersion.current += 1;
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [allowed, loaded, poll]);

  // keep the newest message in view, unless the reader scrolled up to read older ones
  useLayoutEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const older = async () => {
    const first = messages[0];
    if (!first) return;
    const version = closeVersion.current;
    const r = await readMessages(conversationId, { before: first.id, limit: 50 });
    if (version !== closeVersion.current) return;
    if (!r.ok) {
      if (r.code === "not_found") closeUnavailableChat();
      else notify(r.error, "stays");
      return;
    }
    stick.current = false;
    setMore(r.messages.length >= 50);
    adopt(r.messages, "start");
  };

  const send = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (sending || !conv || conv.closed || !text.trim()) return;
    setSending(true);
    setError("");
    const version = closeVersion.current;
    const sent = text;
    const r = await sendMessage(conversationId, sent);
    setSending(false);
    if (version !== closeVersion.current) return;
    if (!r.ok) {
      if (r.code === "not_found") closeUnavailableChat();
      else if (r.code === "closed") {
        closeVersion.current += 1;
        setConv((current) => current && { ...current, closed: true });
      } else setError(r.error);
      return;
    }
    // what was typed while the message was on its way stays: it was not sent
    setText((now) => (now.startsWith(sent) ? now.slice(sent.length).trimStart() : now));
    stick.current = true;
    adopt([r.message], "end");
    void poll();
  };

  if (unreachable)
    return (
      <main id="main" className="pl-page">
        <CouldNotReach retry={open} />
      </main>
    );
  if (unavailable || missing) {
    return (
      <main id="main" className="pl-page">
        <div className="pl-empty">
          <h1>{unavailable ? "This chat is closed." : "This chat is not here."}</h1>
          {missing ? <p>{missing}</p> : null}
          <Link to="/chats" className="pl-btn pl-btn-ink">
            Back to your chats
          </Link>
        </div>
      </main>
    );
  }
  if (!allowed || !me || !conv) {
    return (
      <main id="main" className="pl-page">
        <StillLoading>Opening the chat&hellip;</StillLoading>
      </main>
    );
  }
  const len = text.trim().length;
  const cuts = cutsOf(messages, conv.joined_at, more);
  const cut = (i: number) => (cuts.has(i) ? <li className="pl-msg-cut">{cuts.get(i)}</li> : null);

  return (
    <main id="main" className="pl-page pl-chatpage">
      <p className="pl-back">
        <Link to="/chats">All chats</Link>
      </p>
      <header className="pl-chathead">
        <ChatAvatar other={conv.other} />
        <div>
          <h1>{conv.other.display_name}</h1>
          <p className="pl-tags">
            <span className="pl-tag">{LIKE_KIND_LABEL[conv.kind ?? "date"]}</span>
            {conv.other.example ? (
              <span className="pl-tag pl-tag-example">Fictional sample</span>
            ) : null}
          </p>
        </div>
      </header>

      <section className="pl-chatbox" aria-label={`Messages with ${conv.other.display_name}`}>
        <ol
          className="pl-messages"
          ref={list}
          aria-live="polite"
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
        >
          {more ? (
            <li className="pl-msg-more">
              <button
                type="button"
                className="pl-btn pl-btn-ghost pl-btn-sm"
                onClick={() => void older()}
              >
                Show older messages
              </button>
            </li>
          ) : null}
          {messages.length === 0 ? (
            <li className="pl-msg-empty">
              You matched. Say hello, and say what you would like to do together.
            </li>
          ) : null}
          {messages.map((m, i) => (
            <Fragment key={m.id}>
              {cut(i)}
              <li className={`pl-msg ${m.mine ? "is-mine" : "is-theirs"}`}>
                <p className="pl-msg-text">
                  <MessageText text={m.text} />
                </p>
                <p className="pl-msg-meta">
                  <span>
                    {/* without a person: somebody who is no longer in the profile wrote it */}
                    {!m.mine
                      ? m.author
                      : !m.person_id
                        ? "Your side"
                        : m.person_id === me.person_id
                          ? "You"
                          : m.author}
                  </span>
                  {m.like_id ? (
                    <span className="pl-via pl-via-like">sent with the like</span>
                  ) : null}
                  {m.via === "assistant" ? <span className="pl-via">via assistant</span> : null}
                  <time dateTime={m.at}>{timeOf(m.at, now)}</time>
                </p>
              </li>
            </Fragment>
          ))}
          {cut(messages.length)}
        </ol>

        {conv.other.example ? (
          <p className="pl-chat-closed">
            {MADE_UP_NOTICE}. {FICTIONAL_SAMPLE_REFUSAL}
          </p>
        ) : conv.closed ? (
          <p className="pl-chat-closed" role="status">
            This chat is closed.
          </p>
        ) : (
          <form className="pl-composer" onSubmit={(e) => void send(e)} noValidate>
            <label htmlFor="msg" className="pl-sr">
              Your message
            </label>
            <textarea
              id="msg"
              rows={2}
              value={text}
              maxLength={MESSAGE_MAX + 200}
              placeholder={`Write to ${conv.other.display_name}`}
              onChange={(e) => setText(e.target.value)}
              enterKeyHint={touch ? "enter" : "send"}
              onKeyDown={(e) => {
                // a phone has no Shift and Enter together: there Enter is a new line, Send sends
                if (e.key === "Enter" && !touch && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
              aria-describedby="msg-hint msg-error"
            />
            <button
              type="submit"
              className="pl-btn pl-btn-primary"
              disabled={sending || len === 0 || len > MESSAGE_MAX}
            >
              Send
            </button>
            <p id="msg-hint" className={`pl-fine ${len > MESSAGE_MAX ? "pl-error" : ""}`}>
              {len > MESSAGE_MAX - 200
                ? `${len} of ${MESSAGE_MAX} characters`
                : `Text only. Links and phone numbers are fine. ${
                    touch ? "Enter makes a new line." : "Enter sends, Shift+Enter makes a new line."
                  }`}
            </p>
            <p id="msg-error" className="pl-error" role="alert">
              {error}
            </p>
          </form>
        )}
      </section>

      {!conv.other.example ? (
        <SafetyActions
          householdId={conv.other.id}
          name={conv.other.display_name}
          conversationId={conv.id}
        />
      ) : null}
    </main>
  );
}
