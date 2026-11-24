import { appName } from "@/config/settings";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { ChatAvatar, timeOf } from "@/components/Chat";
import { listConversations } from "@/lib/cherishly/api";
import type { ConversationView } from "@/protocol/types";
import { useDemo, useRequireSignIn } from "@/state/demo";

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
// answered with yes; there is one per pair of profiles.
function Chats() {
  const { with: withId } = Route.useSearch();
  const { me, now } = useDemo();
  const allowed = useRequireSignIn();
  const navigate = useNavigate();
  const [list, setList] = useState<ConversationView[] | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const r = await listConversations();
    if (!r.ok) {
      if (r.code !== "no_household") setError(r.error);
      setList([]);
      return;
    }
    setError("");
    setList(r.conversations);
  }, []);

  useEffect(() => {
    if (!allowed) return;
    void load();
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 8000);
    return () => window.clearInterval(t);
  }, [allowed, load]);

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

  return (
    <main id="main" className="pl-page pl-chats">
      <header className="pl-pagehead">
        <h1>Chats</h1>
        <p>
          When a like is answered with yes, both profiles can write to each other here. Swap
          whatever you like to meet: a messenger, a world, a place.
        </p>
      </header>
      {!allowed || !me || list === null ? (
        <div className="pl-loading" aria-busy="true">
          <p>Opening your chats&hellip;</p>
        </div>
      ) : error ? (
        <p className="pl-error" role="alert">
          {error}
        </p>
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
                      <span className="pl-tag pl-tag-example">Example</span>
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
    </main>
  );
}
