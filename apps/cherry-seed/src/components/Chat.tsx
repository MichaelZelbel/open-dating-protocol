import { Fragment, type ReactNode } from "react";
import type { ConversationView } from "@/protocol/types";

// The other profile's picture, small, or its initials when it has none.
export function ChatAvatar({ other }: { other: ConversationView["other"] }) {
  if (other.picture) {
    return (
      <img
        className="pl-chat-avatar"
        src={other.picture}
        width={48}
        height={48}
        alt=""
        loading="lazy"
        decoding="async"
      />
    );
  }
  const letters = other.display_name
    .split(/\s*(?:&|and|,)\s*/)
    .filter(Boolean)
    .slice(0, 3)
    .map((n) => n.charAt(0).toUpperCase())
    .join("");
  return (
    <span className="pl-chat-avatar pl-chat-avatar-blank" aria-hidden="true">
      {letters}
    </span>
  );
}

const URL_RE = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/gi;

/**
 * A message as text, with web addresses made into links (opened in a new tab, and marked as
 * user-written so they pass on nothing). Nothing else is ever turned into markup.
 */
export function MessageText({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    out.push(
      <a key={at} href={m[0]} target="_blank" rel="noopener noreferrer nofollow ugc">
        {m[0]}
      </a>,
    );
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return (
    <>
      {out.map((part, i) => (
        <Fragment key={i}>{part}</Fragment>
      ))}
    </>
  );
}

export function timeOf(iso: string, now: Date): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (sameDay) return time;
  return `${dayOf(iso, now)}, ${time}`;
}

/** The day, with the year unless it is the one we are in. */
export function dayOf(iso: string, now?: Date): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(d.getFullYear() === now?.getFullYear() ? {} : { year: "numeric" }),
  });
}
