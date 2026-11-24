import { appName } from "@/config/settings";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { linkErrorOf } from "@/lib/auth-links";
import { hasDraft } from "@/lib/draft";
import { useDemo } from "@/state/demo";

// Where the confirmation email's link lands. The Supabase client reads the session from the
// address and signs the person in; this page says so, or says plainly that the link is spent.
export const Route = createFileRoute("/auth/confirm")({
  head: () => ({
    meta: [{ title: `Email confirmed | ${appName()}` }, { name: "robots", content: "noindex" }],
  }),
  component: Confirm,
});

function Confirm() {
  const { me, ready } = useDemo();
  const [linkError, setLinkError] = useState<string | null>(null);
  const [waited, setWaited] = useState(false);
  const [draft, setDraft] = useState(false);

  useEffect(() => {
    setLinkError(linkErrorOf(window.location.hash, window.location.search));
    setDraft(hasDraft());
    const t = window.setTimeout(() => setWaited(true), 5000);
    return () => window.clearTimeout(t);
  }, []);

  if (me) {
    return (
      <main id="main" className="pl-page pl-signin">
        <header className="pl-pagehead">
          <h1>Your email is confirmed.</h1>
          <p>
            Welcome to {appName()}, {me.name}. You are signed in.
          </p>
        </header>
        <div className="pl-row">
          {me.household_id ? (
            <Link to="/account" className="pl-btn pl-btn-primary pl-btn-lg pl-btn-stack">
              <span>Your account</span>
              <small>Your profile and settings</small>
            </Link>
          ) : draft ? (
            <Link to="/profile/new" className="pl-btn pl-btn-primary pl-btn-lg pl-btn-stack">
              <span>Create your profile</span>
              <small>So people can find you</small>
            </Link>
          ) : (
            <Link to="/profile/new" className="pl-btn pl-btn-primary pl-btn-lg pl-btn-stack">
              <span>Create your profile</span>
              <small>So people can find you</small>
            </Link>
          )}
          <Link to="/browse" className="pl-btn pl-btn-ghost pl-btn-lg pl-btn-stack">
            <span>Browse profiles</span>
            <small>Find profiles that fit you</small>
          </Link>
        </div>
      </main>
    );
  }

  if (linkError || (ready && waited)) {
    return (
      <main id="main" className="pl-page pl-signin">
        <div className="pl-empty">
          <h1>{linkError ? "This link does not work any more." : "Almost there."}</h1>
          <p>
            {linkError
              ? "It was used already, or it is more than an hour old. If you confirmed your email before, just sign in. If not, sign in anyway: we offer to send a new link."
              : "If you opened the link on another device, your email is confirmed there. Sign in here to go on."}
          </p>
          <Link to="/signin" className="pl-btn pl-btn-ink">
            Sign in
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main id="main" className="pl-page">
      <div className="pl-loading" aria-busy="true">
        <p>Confirming your email&hellip;</p>
      </div>
    </main>
  );
}
