import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { likeKindOf, matchKindOf } from "@/protocol/matching";
import type { Household, Knock } from "@/protocol/types";
import { CheckIcon, CrossIcon, DoorIcon, HourglassIcon } from "./icons";

// Where a like stands, in one line, with the door that swings open on a yes. The profile it was
// sent to answers once; whoever of them is signed in may answer for all of them.
export function KnockStatus({
  knock,
  incoming,
  theirs,
  answeredByName,
  onAnswer,
  asFriends = false,
  chatLink = true,
}: {
  knock: Knock;
  /** true when the like came to the viewer's household */
  incoming: boolean;
  theirs: Household;
  answeredByName?: string | undefined;
  onAnswer?: ((answer: "yes" | "no" | "yes_as_friends") => void) | undefined;
  /** offer "Yes, as friends": a date like to a profile that is open to friendship */
  asFriends?: boolean;
  /** false on the front page, where the like is an example */
  chatLink?: boolean;
}) {
  const open = knock.status === "door_open";
  // The door swings open once, when the yes arrives while someone is looking.
  const prev = useRef(knock.status);
  const [swing, setSwing] = useState(false);
  useEffect(() => {
    if (prev.current !== "door_open" && knock.status === "door_open") {
      setSwing(true);
      const t = window.setTimeout(() => setSwing(false), 1400);
      prev.current = knock.status;
      return () => window.clearTimeout(t);
    }
    prev.current = knock.status;
    return undefined;
  }, [knock.status]);

  const by =
    knock.answered_via === "assistant"
      ? " (through an assistant)"
      : answeredByName && incoming
        ? ` (${answeredByName})`
        : "";
  let line: string;
  let badge: React.ReactNode;
  if (open) {
    const as = matchKindOf(knock) === "friends" ? " as friends" : "";
    line = incoming
      ? `You liked them back${as}${by}. It is a match: their message is the first one in your chat.`
      : `${theirs.display_name} liked you back${as}${by}. It is a match: your message is the first one in your chat.`;
    badge = (
      <span className="pl-ans pl-ans-yes">
        <CheckIcon /> Yes
      </span>
    );
  } else if (knock.status === "declined") {
    line = incoming ? `You said not this time${by}.` : "Not this time.";
    badge = (
      <span className="pl-ans pl-ans-no">
        <CrossIcon /> Not this time
      </span>
    );
  } else if (knock.status === "withdrawn") {
    line = "This like was withdrawn.";
    badge = null;
  } else {
    line = incoming
      ? "Like them back to match, and their message starts your chat. Or not this time."
      : `Waiting for ${theirs.display_name} to answer.`;
    badge = (
      <span className="pl-ans pl-ans-wait">
        <HourglassIcon /> Waiting
      </span>
    );
  }

  return (
    <div className={`pl-consent-panel pl-knockstatus ${open ? "is-open" : ""}`}>
      <div className="pl-consent-door">
        <DoorIcon open={open} swing={swing} size={52} />
        <div>
          {badge}
          <p className="pl-consent-line">{line}</p>
        </div>
      </div>
      {incoming && onAnswer && knock.status === "waiting" ? (
        <div className="pl-consent-btns">
          <button type="button" className="pl-btn pl-btn-yes" onClick={() => onAnswer("yes")}>
            Like back
          </button>
          {asFriends && likeKindOf(knock) === "date" ? (
            <button
              type="button"
              className="pl-btn pl-btn-ghost"
              onClick={() => onAnswer("yes_as_friends")}
            >
              Yes, as friends
            </button>
          ) : null}
          <button type="button" className="pl-btn pl-btn-ghost" onClick={() => onAnswer("no")}>
            Not this time
          </button>
        </div>
      ) : null}
      {open && chatLink ? (
        <Link
          to="/chats"
          search={{ with: theirs.id }}
          className="pl-btn pl-btn-primary pl-btn-sm pl-knockstatus-chat"
        >
          Open the chat
        </Link>
      ) : null}
    </div>
  );
}
