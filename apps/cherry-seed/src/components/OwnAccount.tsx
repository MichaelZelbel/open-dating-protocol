import { Link, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { appName } from "@/config/settings";
import { useLoginId } from "@/lib/cherishly/use-login-id";
import { ConnectError, goToHome, SENTENCES } from "@/lib/open-dating/connect-account";
import { ownPasswordSentence, type DatingAccount } from "@/lib/open-dating/own-account";
import { useDatingAccount } from "@/lib/open-dating/use-dating-account";
import { useDemo } from "@/state/demo";

// A member whose dating account is their own (issue #331) gives this app the permission to keep it up
// to date, in the browser they use. These are the two places that ask for it: one line in the app, and
// their account settings.

/** Set for the rest of the visit once the member has said "Not now" to the line in the app. */
export const LATER_KEY = "cherishly-allow-later";

/** What to ask of the owner of `account`, in one sentence. */
export const allowSentence = (state: DatingAccount["state"]) =>
  state === "own_password"
    ? // nobody can read the chats of this account, so whoever may be blocked in it does not see them (0107)
      `${ownPasswordSentence()} Until then, some people may not find you here.`
    : `Allow ${appName()} on this device to keep your profile and chats up to date.`;

/** The one button: straight to the page of the account's own home, for this account only. */
export function AllowButton({ account }: { account: DatingAccount }) {
  const loginId = useLoginId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // the browser's back button can bring this page back as it was left
  useEffect(() => {
    const back = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(false);
    };
    window.addEventListener("pageshow", back);
    return () => window.removeEventListener("pageshow", back);
  }, []);
  const go = async () => {
    if (!loginId) return;
    setBusy(true);
    setError("");
    try {
      await goToHome({ known: account.did }, loginId);
    } catch (cause) {
      setError(cause instanceof ConnectError ? cause.message : SENTENCES.away());
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className="pl-btn pl-btn-primary"
        disabled={busy || !loginId}
        onClick={() => void go()}
      >
        {busy
          ? "One moment"
          : account.state === "own_password"
            ? `Allow ${appName()} again`
            : `Allow ${appName()}`}
      </button>
      {error ? (
        <p className="pl-error" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

/** The line in the app, until the member allows it again or says "Not now". */
export function AllowAgainNotice() {
  const { me } = useDemo();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const account = useDatingAccount(me?.person_id);
  const [later, setLater] = useState(false);
  useEffect(() => {
    try {
      setLater(window.sessionStorage.getItem(LATER_KEY) === me?.person_id);
    } catch {
      // storage blocked: the line shows again on the next page load
    }
  }, [me?.person_id]);
  // Both pages say it themselves.
  if (path === "/open-dating" || path === "/account") return null;
  if (!me?.household_id || !account || account.open || later) return null;
  const person = me.person_id;
  return (
    <aside className="pl-allow" aria-label="Your dating account">
      <p>{allowSentence(account.state)}</p>
      <div className="pl-row">
        <AllowButton account={account} />
        <button
          type="button"
          className="pl-btn pl-btn-ghost"
          onClick={() => {
            setLater(true);
            try {
              window.sessionStorage.setItem(LATER_KEY, person);
            } catch {
              // storage blocked
            }
          }}
        >
          Not now
        </button>
      </div>
    </aside>
  );
}

/** "Your own dating account" in the account settings; nothing for everyone else. */
export function OwnAccountSettings() {
  const { me } = useDemo();
  const account = useDatingAccount(me?.person_id);
  if (!me || !account || account.state === "managed") return null;
  return (
    <section className="pl-section" aria-labelledby="own-account">
      <h2 id="own-account">Your own dating account</h2>
      <p className="pl-meta">
        Your profile is kept in an account that belongs to you. {appName()} can change it only from
        a device where you allowed it.
      </p>
      {account.open ? (
        <p>{appName()} is allowed on this device, so there is nothing to do.</p>
      ) : (
        <>
          <p>{allowSentence(account.state)}</p>
          <AllowButton account={account} />
        </>
      )}
      {me.household_id ? null : (
        <p>
          <Link to="/open-dating">Go on with the profile in your account</Link>
        </p>
      )}
    </section>
  );
}
