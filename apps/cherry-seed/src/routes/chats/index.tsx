import { appName } from "@/config/settings";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChatAvatar, timeOf } from "@/components/Chat";
import { CouldNotReach, TryAgain } from "@/components/CouldNotReach";
import { EarlierChats } from "@/components/EarlierChat";
import { WaitingNotice } from "@/components/ReadingNotice";
import {
  listConversations,
  listEarlierChats,
  type EarlierChatRow,
  type Fail,
} from "@/lib/cherishly/api";
import { bringInMyChats, useChatLook } from "@/lib/open-dating/chat-import";
import type { ConversationView } from "@/protocol/types";
import { useDemo, useRequireSignIn } from "@/state/demo";
import { StillLoading } from "@/components/StillLoading";

export const Route = createFileRoute("/chats/")({
  validateSearch: (s: Record<string, unknown>): { with?: string } =>
    typeof s["with"] === "string" && s["with"] ? { with: s["with"] } : {},
  head: () => ({
    meta: [
      { title: `Chats | ${appName()}` },
      { name: "description", content: "Your conversations with the profiles you said yes to." },
    ],
  }),
  component: Chats,
});

// The conversations of the viewer's household, newest first. A chat opens when a like is
// answered with yes; there is one per pair of profiles. Below them, chats that can only be read.
export function Chats() {
  const { me } = useDemo();
  return <ChatList key={me?.person_id ?? ""} />;
}

function ChatList() {
  const { with: withId } = Route.useSearch();
  const { me, now } = useDemo();
  const allowed = useRequireSignIn();
  const navigate = useNavigate();
  const [list, setList] = useState<ConversationView[] | null>(null);
  const [earlier, setEarlier] = useState<EarlierChatRow[] | null>(null);
  // the last look failed: what was here stays, because nothing says that it is gone
  const [failed, setFailed] = useState<Fail | null>(null);
  const looks = useRef(0);
  const look = useChatLook();

  const load = useCallback(async () => {
    // they change seldom: with every fourth look
    if (looks.current++ % 4 === 0)
      void listEarlierChats().then((r) => setEarlier((had) => (r.ok ? r.chats : (had ?? []))));
    const r = await listConversations();
    if (!r.ok && r.code !== "no_household") return setFailed(r);
    setFailed(null);
    setList(r.ok ? r.conversations : []);
  }, []);

  useEffect(() => {
    if (!allowed) return;
    bringInMyChats();
    looks.current = 0;
    void load();
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 8000);
    return () => window.clearInterval(t);
  }, [allowed, load]);

  // chats from another app were just read: they are here now, not with the next look
  const { times } = look;
  const shown = useRef(times);
  useEffect(() => {
    if (!allowed || times === shown.current) return;
    shown.current = times;
    looks.current = 0;
    void load();
  }, [allowed, times, load]);

  // "Open the chat" on a like comes here with the other profile; go straight to the chat
  useEffect(() => {
    if (!withId || !list) return;
    const c = list.find((x) => x.other.id === withId);
    if (c)
      void navigate({
        to: "/chats/$conversationId",
        params: { conversationId: c.id },
        replace: true,
      });
  }, [withId, list, navigate]);

  // while the account cannot be reached that is what the page says, not that it looks once more
  const looking = look.reading === "account" && !(me?.reading && look.end && look.end !== "read");
  // whether there is anything to look for is known in a moment: not "No chats yet." before that
  const asking = look.reading === "asked" && !me?.reading;
  const opening = failed
    ? false
    : list === null || (list.length === 0 && (earlier === null || (asking && !earlier.length)));

  return (
    <main id="main" className="pl-page pl-chats">
      <header className="pl-pagehead">
        <h1>Chats</h1>
        <p>
          When a like is answered with yes, both profiles can write to each other here. Swap
          whatever you like to meet: a messenger, a world, a place.
        </p>
      </header>
      {allowed && me && list && failed ? (
        <div className="pl-row pl-refresh-failed">
          <p className="pl-error" role="alert">
            {failed.code === "network"
              ? "Could not look for new messages. Check your connection."
              : failed.error}
          </p>
          <TryAgain small retry={load} />
        </div>
      ) : null}
      {!allowed || !me || opening ? (
        <StillLoading heading="h2">Opening your chats&hellip;</StillLoading>
      ) : !list ? (
        failed?.code === "network" ? (
          <CouldNotReach heading="h2" retry={load} />
        ) : (
          <p className="pl-error" role="alert">
            {failed?.error}
          </p>
        )
      ) : list.length === 0 && earlier?.length ? null : list.length === 0 && looking ? (
        <div className="pl-loading" aria-busy="true">
          <p>Looking for your chats from other dating apps&hellip;</p>
        </div>
      ) : list.length === 0 && me.reading ? (
        <WaitingNotice me={me} />
      ) : list.length === 0 ? (
        <div className="pl-empty">
          <h2>No chats yet.</h2>
          <p>A chat opens when someone says yes to your like, or you say yes to theirs.</p>
          <div className="pl-row">
            <Link to="/browse" className="pl-btn pl-btn-ink">
              Browse profiles
            </Link>
            <Link to="/likes" search={{ tab: "incoming" }} className="pl-btn pl-btn-ghost">
              See your likes
            </Link>
          </div>
        </div>
      ) : (
        <ul className="pl-chatlist">
          {list.map((c) => (
            <li key={c.id}>
              <Link
                to="/chats/$conversationId"
                params={{ conversationId: c.id }}
                className={`pl-chatrow ${c.unread ? "is-unread" : ""}`}
              >
                <ChatAvatar other={c.other} />
                <span className="pl-chatrow-main">
                  <span className="pl-chatrow-name">
                    {c.other.display_name}
                    {c.other.example ? (
                      <span className="pl-tag pl-tag-example">Fictional sample</span>
                    ) : null}
                  </span>
                  <span className="pl-chatrow-last">
                    {c.last_message
                      ? `${c.last_message.mine ? "You: " : ""}${c.last_message.text}`
                      : "Say hello."}
                  </span>
                </span>
                <span className="pl-chatrow-side">
                  <time dateTime={c.last_message?.at ?? c.created_at}>
                    {timeOf(c.last_message?.at ?? c.created_at, now)}
                  </time>
                  {c.unread ? (
                    <span className="pl-count" aria-label={`${c.unread} unread`}>
                      {c.unread}
                    </span>
                  ) : null}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {allowed && me && (list || failed) ? <EarlierChats chats={earlier ?? []} now={now} /> : null}
      {allowed && me && looking && (list?.length || earlier?.length) ? (
        <p className="pl-fine" role="status">
          Looking for more chats from other dating apps&hellip;
        </p>
      ) : null}
    </main>
  );
}
