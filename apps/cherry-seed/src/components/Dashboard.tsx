import { Link } from "@tanstack/react-router";
import { householdOfPerson } from "@/protocol/ops";
import { likeKindOf } from "@/protocol/matching";
import { useDemo } from "@/state/demo";

export function Dashboard() {
  const { state, me } = useDemo();
  if (!state || !me) return null;

  const yours = householdOfPerson(state, me.person_id);
  if (!yours) {
    return (
      <main id="main" className="pl-page pl-dashboard">
        <header className="pl-pagehead">
          <h1>Welcome, {me.name}</h1>
          <p>Create your profile to meet people who want the same kind of together.</p>
        </header>
        <Link to="/profile/new" className="pl-btn pl-btn-primary pl-btn-lg">
          Create your profile
        </Link>
      </main>
    );
  }

  const incoming = state.knocks.filter(
    (k) => k.to_household_id === yours.id && k.status === "waiting",
  );
  const matches = state.knocks.filter(
    (k) =>
      (k.to_household_id === yours.id || k.from_household_id === yours.id) &&
      k.status === "door_open",
  );
  const outgoing = state.knocks.filter(
    (k) => k.from_household_id === yours.id && k.status === "waiting",
  );
  const nameOf = (id: string) => state.households.find((h) => h.id === id)?.display_name;

  return (
    <main id="main" className="pl-page pl-dashboard">
      <header className="pl-pagehead">
        <h1>Welcome back, {me.name}</h1>
        <p>Here is what is happening with your profile.</p>
      </header>
      <div className="pl-dashboard-grid">
        <section className="pl-dashboard-card" aria-labelledby="home-answer">
          <h2 id="home-answer">Likes to answer</h2>
          {incoming.length ? (
            <>
              <p>
                {incoming.length} {incoming.length === 1 ? "person is" : "people are"} waiting for
                your answer.
              </p>
              <ul>
                {incoming.slice(0, 3).map((k) => (
                  <li key={k.id}>
                    {nameOf(k.from_household_id) ?? "Someone"} sent you a {likeKindOf(k)} like and
                    wrote to you
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p>No likes need an answer right now.</p>
          )}
          <Link to="/likes" search={{ tab: "incoming" }} className="pl-btn pl-btn-ink pl-btn-sm">
            See likes you received
          </Link>
        </section>

        <section className="pl-dashboard-card" aria-labelledby="home-chats">
          <h2 id="home-chats">Your chats</h2>
          <p>
            {me.unread
              ? `${me.unread} ${me.unread === 1 ? "message needs" : "messages need"} a look.`
              : "No unread messages right now."}
          </p>
          <Link to="/chats" className="pl-btn pl-btn-ghost pl-btn-sm">
            Open chats
          </Link>
        </section>

        <section className="pl-dashboard-card" aria-labelledby="home-matches">
          <h2 id="home-matches">Matches</h2>
          <p>
            {matches.length
              ? `${matches.length} ${matches.length === 1 ? "match" : "matches"} so far.`
              : "No matches yet. When someone likes you back, you can chat."}
          </p>
          <Link to="/chats" className="pl-btn pl-btn-ghost pl-btn-sm">
            See matches and chats
          </Link>
        </section>

        <section className="pl-dashboard-card" aria-labelledby="home-sent">
          <h2 id="home-sent">Likes you sent</h2>
          <p>
            {outgoing.length
              ? `${outgoing.length} ${outgoing.length === 1 ? "like is" : "likes are"} waiting for an answer.`
              : "No likes are waiting for an answer."}
          </p>
          <Link to="/likes" search={{ tab: "outgoing" }} className="pl-btn pl-btn-ghost pl-btn-sm">
            See likes you sent
          </Link>
        </section>
      </div>
      <p className="pl-dashboard-browse">
        <Link to="/browse" className="pl-btn pl-btn-primary">
          Browse profiles
        </Link>
      </p>
    </main>
  );
}
