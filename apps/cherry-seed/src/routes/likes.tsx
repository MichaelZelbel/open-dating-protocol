import { appName } from "@/config/settings";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { KnockStatus } from "@/components/KnockStatus";
import { Portrait } from "@/components/LightCard";
import { ago, placeText } from "@/lib/format";
import { LIKE_KIND_LABEL, likeKindOf, openToFriends } from "@/protocol/matching";
import { householdOfPerson } from "@/protocol/ops";
import { doorLabel, normalDoor } from "@/protocol/rules";
import type { Household, Knock, State } from "@/protocol/types";
import { useDemo, useRequireSignIn } from "@/state/demo";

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
  component: Knocks,
});

function KnockItem({
  knock,
  state,
  yours,
  direction,
}: {
  knock: Knock;
  state: State;
  yours: Household;
  direction: Tab;
}) {
  const { run, now, notify } = useDemo();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const otherId = direction === "incoming" ? knock.from_household_id : knock.to_household_id;
  const other = state.households.find((h) => h.id === otherId);
  const light = state.lights.find((l) => l.id === knock.light_id);
  const outgoing = direction === "outgoing";
  if (!other) return null;
  const sender = yours.people.find((p) => p.id === knock.sent_by);
  const answeredBy = yours.people.find((p) => p.id === knock.answered_by);

  const answer = (a: "yes" | "no" | "yes_as_friends") => {
    setError("");
    const r = run({ type: "answerKnock", knock_id: knock.id, answer: a });
    if (!r.ok) setError(r.error);
    else if (a !== "no")
      notify(
        `It is a match${a === "yes_as_friends" ? ", as friends" : ""}. Their message is the first one in your chat with ${other.display_name}.`,
      );
  };

  return (
    <li className={`pl-knock status-${knock.status}`}>
      <div className="pl-knock-head">
        <Portrait h={other} />
        <div>
          <h3>
            {direction === "incoming"
              ? `${other.display_name} liked your profile and wrote:`
              : `${sender && yours.people.length > 1 ? sender.name : "You"} liked ${other.display_name} and wrote:`}
          </h3>
          <p className="pl-meta">
            {light ? `${placeText(light.where, light)}. ` : ""}
            {direction === "incoming" ? "Liked" : "Sent"} {ago(knock.created_at, now)}.
          </p>
          <p className="pl-tags">
            <span className="pl-tag">{LIKE_KIND_LABEL[likeKindOf(knock)]} like</span>
          </p>
          <p className="pl-door-label">{doorLabel(normalDoor(knock.sent_via), outgoing)}</p>
        </div>
      </div>
      <blockquote className="pl-reason" aria-label="The message sent with the like">
        {knock.reason}
      </blockquote>
      <KnockStatus
        knock={knock}
        incoming={!outgoing}
        theirs={other}
        answeredByName={yours.people.length > 1 ? answeredBy?.name : undefined}
        onAnswer={answer}
        asFriends={!!light && openToFriends(light, yours, state.choices?.open_to)}
      />
      {error ? (
        <p className="pl-error" role="alert">
          {error}
        </p>
      ) : null}
      {outgoing && knock.status === "waiting" ? (
        <div className="pl-knock-actions">
          {confirming ? (
            <>
              <button
                type="button"
                className="pl-btn pl-btn-danger pl-btn-sm"
                onClick={() => {
                  const r = run({ type: "withdrawKnock", knock_id: knock.id });
                  if (!r.ok) setError(r.error);
                  else notify("Like withdrawn.");
                }}
              >
                Yes, withdraw this like
              </button>
              <button
                type="button"
                className="pl-btn pl-btn-ghost pl-btn-sm"
                onClick={() => setConfirming(false)}
              >
                Keep it
              </button>
            </>
          ) : (
            <button
              type="button"
              className="pl-btn pl-btn-ghost pl-btn-sm"
              onClick={() => setConfirming(true)}
            >
              Withdraw like
            </button>
          )}
        </div>
      ) : null}
    </li>
  );
}

function Knocks() {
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
        <div className="pl-loading" aria-busy="true">
          <p>Loading likes&hellip;</p>
        </div>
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
  const incoming = state.knocks
    .filter((k) => k.to_household_id === yours.id)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const outgoing = state.knocks
    .filter((k) => k.from_household_id === yours.id)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const list = tab === "incoming" ? incoming : outgoing;
  const needIn = incoming.filter((k: Knock) => k.status === "waiting").length;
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
          aria-controls="panel-knocks"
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
          aria-controls="panel-knocks"
          onClick={() => go("outgoing")}
        >
          Likes you sent
        </button>
      </div>

      <div role="tabpanel" id="panel-knocks" aria-labelledby={`tab-${tab}`}>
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
          <ul className="pl-knocklist">
            {list.map((k) => (
              <KnockItem key={k.id} knock={k} state={state} yours={yours} direction={tab} />
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
