import { appName } from "@/config/settings";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ProviderButtons, SignInForm, SignUpForm } from "@/components/AccountForms";
import { linkErrorOf } from "@/lib/auth-links";
import { useDemo } from "@/state/demo";

type Search = { next?: string; mode?: "signup" };

// Only paths on this site are followed after signing in.
function safeNext(next: string | undefined): string {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/browse";
}

export const Route = createFileRoute("/signin")({
  validateSearch: (s: Record<string, unknown>): Search => ({
    ...(typeof s["next"] === "string" ? { next: s["next"] } : {}),
    ...(s["mode"] === "signup" ? { mode: "signup" as const } : {}),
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
  const { next, mode } = Route.useSearch();
  const navigate = useNavigate();
  const { me, ready, reload, notify } = useDemo();
  const target = safeNext(next);
  const [providerFailed, setProviderFailed] = useState(false);

  // A cancelled or failed provider sign-in comes back here with the error in the address.
  useEffect(() => {
    if (!linkErrorOf(window.location.hash, window.location.search)) return;
    setProviderFailed(true);
    const url = new URL(window.location.href);
    url.searchParams.delete("error");
    url.searchParams.delete("error_description");
    window.history.replaceState(window.history.state, "", url.pathname + url.search);
  }, []);

  useEffect(() => {
    if (ready && me) void navigate({ href: target, replace: true });
  }, [ready, me, navigate, target]);

  const done = (text: string) => async () => {
    await reload();
    notify(text);
    void navigate({ href: target, replace: true });
  };

  const signup = mode === "signup";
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
          search={{ ...(next ? { next } : {}) }}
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
          <ProviderButtons next={target} />
          {signup ? (
            <SignUpForm submitLabel="Create my account" />
          ) : (
            <SignInForm onDone={done("Welcome back.")} />
          )}
        </div>
        <aside className="pl-signin-aside">
          <h2>Before you start</h2>
          <ul className="pl-plain">
            <li>You can browse fictional sample profiles before signing in.</li>
            <li>
              After signing in, create your profile to see real profiles that may fit yours.
            </li>
            <li>Nobody can message you until you have said yes to their like.</li>
          </ul>
        </aside>
      </div>
    </main>
  );
}
