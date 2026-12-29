import { appName } from "@/config/settings";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ProviderButtons, SignInForm, SignUpForm } from "@/components/AccountForms";
import { SAMPLES_LINE } from "@/components/samples-line";
import { createProfileReplacement, signInNotes, useOpeningState } from "@/extensions/registry";
import type { SignInNotes } from "@/extensions/types";
import { linkErrorOf } from "@/lib/auth-links";
import { ACCOUNT_PAGE } from "@/lib/open-dating/account-return";
import { safeNext } from "@/lib/auth-next";
import { providerLinkChecked, providerLinkHandled } from "@/lib/cherishly/client";
import { useDemo } from "@/state/demo";

// What the page says beside the form, unless a part of the build says something else (signInNotes).
const BEFORE_YOU_START: SignInNotes = {
  title: "Before you start",
  lines: [
    SAMPLES_LINE,
    "After signing in, create your profile to see real profiles that may fit yours.",
    "Nobody can message you until you have said yes to their like.",
  ],
};

// fresh=keys: the recovery file asked for a fresh sign-in (odp-managed, operation "export"), which
// only an emailed code, a provider or Telegram gives: a password does not count there.
type Search = { next?: string; mode?: "signup"; fresh?: "keys" };

export const Route = createFileRoute("/signin")({
  validateSearch: (s: Record<string, unknown>): Search => ({
    ...(typeof s["next"] === "string" ? { next: s["next"] } : {}),
    ...(s["mode"] === "signup" ? { mode: "signup" as const } : {}),
    ...(s["fresh"] === "keys" ? { fresh: "keys" as const } : {}),
  }),
  head: () => ({
    meta: [
      { title: `Sign in | ${appName()}` },
      {
        name: "description",
        content: "One login per person. Sign in, or make your account in a minute.",
      },
    ],
  }),
  component: SignIn,
});

function SignIn() {
  const { next, mode, fresh } = Route.useSearch();
  const navigate = useNavigate();
  const { me, ready, reload, notify } = useDemo();
  const target = safeNext(next) ?? "/browse";
  // The page asked for, if any: a new account's confirmation link leads on to it too.
  const followed = next && target === next ? next : undefined;
  const [providerFailed, setProviderFailed] = useState(false);
  const [providerReady, setProviderReady] = useState(false);
  // opening day changes the words beside the form by itself (null while unknown reads as not open)
  const open = useOpeningState();

  // A cancelled or failed provider sign-in comes back here with the error in the address.
  useEffect(() => {
    if (linkErrorOf(window.location.hash, window.location.search)) {
      setProviderFailed(true);
      const url = new URL(window.location.href);
      url.searchParams.delete("error");
      url.searchParams.delete("error_description");
      window.history.replaceState(window.history.state, "", url.pathname + url.search);
    }
    const callback = providerLinkChecked();
    if (!callback) {
      setProviderReady(true);
      return;
    }
    let active = true;
    void callback.then(async (success) => {
      if (!active) return;
      providerLinkHandled();
      if (success) await reload();
      else setProviderFailed(true);
      if (active) setProviderReady(true);
    });
    return () => {
      active = false;
    };
  }, [reload]);

  useEffect(() => {
    if (providerReady && ready && me) void navigate({ href: target, replace: true });
  }, [providerReady, ready, me, navigate, target]);

  // "Welcome back" is for somebody who has a profile here; a new person is only told they are in.
  const done = async () => {
    const person = await reload();
    notify(person?.household_id ? "Welcome back." : "You are signed in.");
    void navigate({ href: target, replace: true });
  };
  const [codeSent, setCodeSent] = useState(false);

  const signup = mode === "signup";
  const forKeys = fresh === "keys" && !signup;
  // They have an account in another dating app: this sign-in comes first, then that account's home.
  const bringsAccount = followed === ACCOUNT_PAGE;
  const notes = signInNotes(followed, signup ? "signup" : "signin", open) ?? BEFORE_YOU_START;
  // A part of the build that replaces making a profile (a join page) is where new people start, so
  // the sign-up tab sends them there instead of making a login here.
  const join = createProfileReplacement();
  return (
    <main id="main" className="pl-page pl-signin">
      <header className="pl-pagehead">
        <h1>{signup ? "Create your sign-in" : "Sign in"}</h1>
        <p>
          One account runs your profile, whether that is you alone, a couple or a group. Partners
          can get a login of their own later, if they like.
        </p>
      </header>
      <div className="pl-tabs-row" role="tablist" aria-label="Sign in or make an account">
        <Link
          to="/signin"
          search={{ ...(next ? { next } : {}), ...(fresh ? { fresh } : {}) }}
          role="tab"
          aria-selected={!signup}
          replace
        >
          I have an account
        </Link>
        <Link
          to="/signin"
          search={{ ...(next ? { next } : {}), mode: "signup" }}
          role="tab"
          aria-selected={signup}
          replace
        >
          I am new here
        </Link>
      </div>
      <div className="pl-signin-body" role="tabpanel">
        <div>
          {providerFailed ? (
            <p className="pl-error" role="alert">
              That sign-in did not finish, so nothing was changed. Try again, or use your email.
            </p>
          ) : null}
          {bringsAccount && !codeSent ? (
            <p className="pl-note">
              Sign in with your email first. After that you choose where your dating account is.
            </p>
          ) : null}
          {forKeys ? (
            <p className="pl-note">
              To download your keys, sign in with one of the buttons below or with a code we email
              you. Your password is not enough here, because anyone who got into your account could
              have changed it.
            </p>
          ) : null}
          {signup && join ? null : <ProviderButtons next={target} />}
          {signup && join ? (
            <p className="pl-note">
              New here? Start on the join page.{" "}
              <Link to={join.to} className="pl-btn pl-btn-primary">
                {join.label}
              </Link>
            </p>
          ) : signup ? (
            <SignUpForm submitLabel="Create my account" {...(followed ? { next: followed } : {})} />
          ) : (
            <SignInForm
              onDone={done}
              onCodeSent={() => setCodeSent(true)}
              {...(followed ? { next: followed } : {})}
              {...(forKeys ? { codeOnly: true } : {})}
              startWithCode
            />
          )}
          {bringsAccount || forKeys ? null : (
            <p className="pl-fine pl-other-account">
              <Link to="/signin" search={{ next: ACCOUNT_PAGE }}>
                I already have a dating profile from another app
              </Link>
            </p>
          )}
        </div>
        <aside className="pl-signin-aside">
          <h2>{notes.title}</h2>
          <ul className="pl-plain">
            {notes.lines.map((line) => (
              <li key={line}>
                {line === SAMPLES_LINE ? (
                  <>
                    You can <Link to="/browse">browse fictional sample profiles</Link> before
                    signing in.
                  </>
                ) : (
                  line
                )}
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </main>
  );
}
