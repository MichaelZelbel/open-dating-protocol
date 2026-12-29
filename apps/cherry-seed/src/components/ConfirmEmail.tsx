import { appName } from "@/config/settings";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { linkErrorOf } from "@/lib/auth-links";
import { safeNext } from "@/lib/auth-next";
import {
  acceptEmailLink,
  declineEmailLink,
  emailLinkChecked,
  emailLinkHeld,
} from "@/lib/cherishly/client";
import { useLoginId } from "@/lib/cherishly/use-login-id";
import { hasDraft } from "@/lib/draft";
import { useDemo } from "@/state/demo";
import { SwitchAccountQuestion } from "./SwitchAccountQuestion";

/**
 * Where the confirmation email's link lands. The Supabase client reads the session from the
 * address and signs the person in; this page says so, or says plainly that the link is spent. With
 * `next` (a page the sign-up began from, such as a Together Test result to keep) it goes straight
 * on there, but only after this very link signed the person in: not on a spent link, and not while
 * an older session in this browser is still the one signed in. When someone is signed in here
 * already, the link waits until they say which account they want (SwitchAccountQuestion).
 */
export function ConfirmEmail({ next = null }: { next?: string | null }) {
  const { me, ready } = useDemo();
  const loginId = useLoginId();
  const navigate = useNavigate();
  const target = safeNext(next);
  const [linkError, setLinkError] = useState(false);
  const [waited, setWaited] = useState(false);
  const [draft, setDraft] = useState(false);
  const [confirmedAccount, setConfirmedAccount] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    setLinkError(Boolean(linkErrorOf(window.location.hash, window.location.search)));
    setDraft(hasDraft());
    setHeld(emailLinkHeld());
    const t = window.setTimeout(() => setWaited(true), 5000);
    let here = true;
    void emailLinkChecked().then((result) => {
      if (!here) return;
      setChecking(false);
      if (result === "failed") setLinkError(true);
      else if (result?.type === "signup") setConfirmedAccount(result.accountId);
    });
    return () => {
      here = false;
      window.clearTimeout(t);
    };
  }, []);

  const goOn = Boolean(
    me && target && confirmedAccount && loginId === confirmedAccount && !linkError,
  );
  useEffect(() => {
    if (goOn && target) void navigate({ href: target, replace: true });
  }, [goOn, target, navigate]);

  if (held)
    return (
      <SwitchAccountQuestion
        link="confirm"
        onContinue={() => {
          setHeld(false);
          setChecking(true);
          acceptEmailLink();
        }}
        onStay={() => {
          setHeld(false);
          declineEmailLink();
          void navigate({ to: "/browse", replace: true });
        }}
      />
    );

  // the link chosen just now is being used; the account signed in until now is still on screen
  if (checking)
    return (
      <main id="main" className="pl-page">
        <div className="pl-loading" aria-busy="true">
          <p>Confirming your email&hellip;</p>
        </div>
      </main>
    );

  // with a page to go on to, wait for this link's own sign-in (an older session may show meanwhile)
  if (goOn || (me && target && !linkError && !waited))
    return (
      <main id="main" className="pl-page">
        <div className="pl-loading" aria-busy="true">
          <p>Your email is confirmed. Taking you back&hellip;</p>
        </div>
      </main>
    );

  if (me && !linkError) {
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
          <Link to="/signin" search={target ? { next: target } : {}} className="pl-btn pl-btn-ink">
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
