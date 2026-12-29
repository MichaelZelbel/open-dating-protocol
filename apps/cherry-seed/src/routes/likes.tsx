import { appName } from "@/config/settings";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Confirm } from "@/components/Confirm";
import { openerProps } from "@/components/confirm-focus";
import { LikeStatus } from "@/components/LikeStatus";
import { Portrait } from "@/components/ListingCard";
import { SafetyActions } from "@/components/SafetyActions";
import { ago, placeText } from "@/lib/format";
import { LIKE_KIND_LABEL, likeKindOf, openToFriends } from "@/protocol/matching";
import { householdOfPerson } from "@/protocol/ops";
import { MADE_UP_NOTICE, doorLabel, normalDoor } from "@/protocol/rules";
import type { Household, Like, State } from "@/protocol/types";
import { useDemo, useRequireSignIn } from "@/state/demo";
import { StillLoading } from "@/components/StillLoading";

type Tab = "incoming" | "outgoing";

export const Route = createFileRoute("/likes")({
  validateSearch: (s: Record<string, unknown>): { tab: Tab } => ({
    tab: s["tab"] === "outgoing" ? "outgoing" : "incoming",
  }),
  head: () => ({
    meta: [
      { title: `Likes | ${appName()}` },
      {
        name: "description",
        content: "Who liked your profile, and where your own likes stand.",
      },
    ],
  }),
  component: Likes,
});

// One like. A like received from a real profile carries Block and Report under it, because its
// message is often the first word a stranger sends; the page stays on Likes after a block.
export function LikeItem({
  like,
  state,
  yours,
  direction,
}: {
  like: Like;
  state: State;
  yours: Household;
  direction: Tab;
}) {
  const { run, now, notify } = useDemo();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const otherId = direction === "incoming" ? like.from_household_id : like.to_household_id;
  const other = state.households.find((h) => h.id === otherId);
  const listing = state.listings.find((l) => l.id === like.listing_id);
  const outgoing = direction === "outgoing";
  if (!other) return null;
  const madeUp = Boolean(other.example || other.sample);
  const sender = yours.people.find((p) => p.id === like.sent_by);
  const answeredBy = yours.people.find((p) => p.id === like.answered_by);

  // the good news waits for the server's yes; its no is told by a notice of its own
  const answer = async (a: "yes" | "no" | "yes_as_friends") => {
    setError("");
    const r = run({ type: "answerLike", like_id: like.id, answer: a });
    if (!r.ok) return setError(r.error);
    if (a !== "no" && (await r.answer).ok)
      notify(
        `It is a match${a === "yes_as_friends" ? ", as friends" : ""}. Their message is the first one in your chat with ${other.display_name}.`,
      );
  };
  const withdraw = async () => {
    setError("");
    const r = run({ type: "withdrawLike", like_id: like.id });
    if (!r.ok) return setError(r.error);
    if ((await r.answer).ok) notify("Like withdrawn.");
  };

  return (
    <li className={`pl-like status-${like.status}`}>
      <div className="pl-like-head">
        <Portrait h={other} />
        <div>
          <h3>
            {direction === "incoming"
              ? `${other.display_name} liked your profile and wrote:`
              : `${sender && yours.people.length > 1 ? sender.name : "You"} liked ${other.display_name} and wrote:`}
          </h3>
          <p className="pl-meta">
            {listing ? `${placeText(listing.where, listing)}. ` : ""}
            {direction === "incoming" ? "Liked" : "Sent"} {ago(like.created_at, now)}.
          </p>
          <p className="pl-tags">
            <span className="pl-tag">{LIKE_KIND_LABEL[likeKindOf(like)]} like</span>
          </p>
          <p className="pl-door-label">{doorLabel(normalDoor(like.sent_via), outgoing)}</p>
        </div>
      </div>
      <blockquote className="pl-reason" aria-label="The message sent with the like">
        {like.reason}
      </blockquote>
      {other.example ? <p className="pl-fine">{MADE_UP_NOTICE}</p> : null}
      <LikeStatus
        like={like}
        incoming={!outgoing}
        theirs={other}
        answeredByName={yours.people.length > 1 ? answeredBy?.name : undefined}
        onAnswer={other.example ? undefined : (a) => void answer(a)}
        asFriends={!!listing && openToFriends(listing, yours, state.choices?.open_to)}
      />
      {error ? (
        <p className="pl-error" role="alert">
          {error}
        </p>
      ) : null}
      {outgoing && like.status === "waiting" ? (
        <div className="pl-like-actions">
          {confirming ? (
            <Confirm
              openerKey={`withdraw-${like.id}`}
              question={`Withdraw your like for ${other.display_name}?`}
              yes="Yes, withdraw this like"
              no="Keep it"
              onYes={() => void withdraw()}
              onNo={() => setConfirming(false)}
            />
          ) : (
            <button
              type="button"
              className="pl-btn pl-btn-ghost pl-btn-sm"
              {...openerProps(`withdraw-${like.id}`)}
              onClick={() => setConfirming(true)}
            >
              Withdraw like
            </button>
          )}
        </div>
      ) : null}
      {!outgoing && !madeUp ? (
        <SafetyActions householdId={other.id} name={other.display_name} afterBlock="stay" />
      ) : null}
    </li>
  );
}

function Likes() {
  const { tab } = Route.useSearch();
  const navigate = useNavigate();
  const { state, me } = useDemo();
  const allowed = useRequireSignIn();

  if (!state || !allowed || !me) {
    return (
      <main id="main" className="pl-page">
        <header className="pl-pagehead">
          <h1>Likes</h1>
        </header>
        <StillLoading heading="h2">Loading likes&hellip;</StillLoading>
      </main>
    );
  }
  const yours = householdOfPerson(state, me.person_id);
  if (!yours) {
    return (
      <main id="main" className="pl-page">
        <header className="pl-pagehead">
          <h1>Likes</h1>
        </header>
        <div className="pl-empty">
          <h2>No profile, no likes yet.</h2>
          <p>
            Say who you are and create your profile. Then people can like you, and you can like
            them.
          </p>
          <Link to="/profile/new" className="pl-btn pl-btn-primary">
            Create your profile
          </Link>
        </div>
      </main>
    );
  }
  const incoming = state.likes
    .filter((k) => k.to_household_id === yours.id)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const outgoing = state.likes
    .filter((k) => k.from_household_id === yours.id)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const list = tab === "incoming" ? incoming : outgoing;
  const needIn = incoming.filter((k: Like) => k.status === "waiting").length;
  const go = (t: Tab) => void navigate({ to: "/likes", search: { tab: t } });

  return (
    <main id="main" className="pl-page">
      <header className="pl-pagehead">
        <h1>Likes</h1>
        <p>
          Every like comes with a first message. Like them back and it is a match: the message is
          the first one in your chat.
        </p>
      </header>

      <div className="pl-tabs-row" role="tablist" aria-label="Likes">
        <button
          type="button"
          role="tab"
          id="tab-incoming"
          aria-selected={tab === "incoming"}
          aria-controls="panel-likes"
          onClick={() => go("incoming")}
        >
          Likes you received
          {needIn ? <span className="pl-count">{needIn}</span> : null}
        </button>
        <button
          type="button"
          role="tab"
          id="tab-outgoing"
          aria-selected={tab === "outgoing"}
          aria-controls="panel-likes"
          onClick={() => go("outgoing")}
        >
          Likes you sent
        </button>
      </div>

      <div role="tabpanel" id="panel-likes" aria-labelledby={`tab-${tab}`}>
        {list.length === 0 ? (
          <div className="pl-empty">
            <h2>
              {tab === "incoming" ? "Nobody has liked yet." : "You have not liked anyone yet."}
            </h2>
            <p>
              {tab === "incoming"
                ? "Keep a profile on and people will find it."
                : "Browse profiles and like a profile that sounds like you."}
            </p>
            <Link to={tab === "incoming" ? "/profile" : "/browse"} className="pl-btn pl-btn-ink">
              {tab === "incoming" ? "See your profile" : "Browse profiles"}
            </Link>
          </div>
        ) : (
          <ul className="pl-likelist">
            {list.map((k) => (
              <LikeItem key={k.id} like={k} state={state} yours={yours} direction={tab} />
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
