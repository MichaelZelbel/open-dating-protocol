import { appName } from "@/config/settings";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { SignUpForm } from "@/components/AccountForms";
import { CouldNotReach } from "@/components/CouldNotReach";
import {
  acceptInvite,
  clearPendingInvite,
  inviteInfo,
  pendingInvite,
  type InviteInfo,
} from "@/lib/cherishly/api";
import { joinList } from "@/protocol/matching";
import { useDemo } from "@/state/demo";
import { StillLoading } from "@/components/StillLoading";

export const Route = createFileRoute("/join/$token")({
  head: () => ({
    meta: [
      { title: `You are invited | ${appName()}` },
      { name: "description", content: "Someone invited you to join their account." },
      // a personal link: keep it out of search engines and link previews
      { name: "robots", content: "noindex" },
    ],
  }),
  component: Join,
});

type Loaded = { ok: true; info: InviteInfo } | { ok: false; error: string; code: string };

function Join() {
  const { token } = Route.useParams();
  const navigate = useNavigate();
  const { me, ready, reload, notify } = useDemo();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // the invite that is read right now; none once the page is left
  const reading = useRef("");
  const read = useCallback(async () => {
    reading.current = token;
    const r = await inviteInfo(token);
    if (reading.current === token) setLoaded(r);
  }, [token]);
  useEffect(() => {
    void read();
    return () => {
      reading.current = "";
    };
  }, [read]);

  // said as soon as it is known: without a connection the rest of the app does not arrive either
  if (loaded && !loaded.ok && loaded.code === "network")
    return (
      <main id="main" className="pl-page">
        <CouldNotReach retry={() => Promise.all([read(), ready ? null : reload()])} />
      </main>
    );
  if (!loaded || !ready) {
    return (
      <main id="main" className="pl-page">
        <StillLoading>Reading the invite&hellip;</StillLoading>
      </main>
    );
  }
  if (!loaded.ok) {
    return (
      <main id="main" className="pl-page">
        <div className="pl-empty">
          <h1>This invite does not open anything.</h1>
          <p>{loaded.error}</p>
          <Link to="/" className="pl-btn pl-btn-ink">
            Back to the start
          </Link>
        </div>
      </main>
    );
  }
  const info = loaded.info;
  const others = info.people.filter((n) => n !== info.name);

  const join = async () => {
    setBusy(true);
    setError("");
    const res = await acceptInvite(token);
    setBusy(false);
    if (!res.ok) return setError(res.error);
    if ((await pendingInvite()) === token) await clearPendingInvite();
    await reload();
    notify(`You joined ${res.household}.`);
    void navigate({ to: "/account" });
  };

  return (
    <main id="main" className="pl-page pl-join">
      <header className="pl-pagehead">
        <p className="pl-kicker">An invite for {info.name}</p>
        <h1>
          {info.invited_by} invited you to join the account of {info.household}.
        </h1>
        <p>
          {me ? "Join" : "Create your own sign-in to join"} {joinList(others)}. With your own login
          you can answer likes and write in your profile&rsquo;s chats too, with the same say as
          everyone else in your account. You can also read all its chats, even earlier ones from
          another app.
        </p>
      </header>
      {me && me.household_id ? (
        <div className="pl-empty">
          <p>
            You are signed in as {me.name}, who already has an account. One login is one person: to
            accept this invite as someone else, sign out first (in the menu), then open this link
            again.
          </p>
        </div>
      ) : me ? (
        <div className="pl-form pl-account-form">
          <p>
            You are signed in as {me.name}. Join {info.household} with this login?
          </p>
          <p className="pl-error" role="alert">
            {error}
          </p>
          <div className="pl-row">
            <button
              type="button"
              className="pl-btn pl-btn-primary pl-btn-lg"
              disabled={busy}
              onClick={() => void join()}
            >
              {busy ? "One moment" : `Join ${info.household}`}
            </button>
            <button
              type="button"
              className="pl-btn pl-btn-ghost pl-btn-lg"
              disabled={busy}
              onClick={() =>
                void (async () => {
                  if ((await pendingInvite()) === token) await clearPendingInvite();
                  void navigate({ to: "/browse" });
                })()
              }
            >
              No, thanks
            </button>
          </div>
        </div>
      ) : (
        <>
          <SignUpForm
            submitLabel={`Join ${info.household}`}
            defaultName={info.name}
            inviteToken={token}
            after={`and you join ${info.household}`}
          />
          <p className="pl-fine">
            You have a login already?{" "}
            <Link to="/signin" search={{ next: `/join/${token}` }}>
              Sign in
            </Link>{" "}
            and come back to this link.
          </p>
        </>
      )}
    </main>
  );
}
