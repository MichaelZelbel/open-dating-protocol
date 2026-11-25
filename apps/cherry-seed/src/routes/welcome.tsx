import { appName } from "@/config/settings";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { CONSENT_TEXT, TermsLine, detailsProblem } from "@/components/AccountForms";
import { finishSignUp, signOut } from "@/lib/cherishly/api";
import { useDemo, useRequireSignIn } from "@/state/demo";

type Search = { next?: string };

// Only paths on this site are followed after finishing.
function safeNext(next: string | undefined): string {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/browse";
}

export const Route = createFileRoute("/welcome")({
  validateSearch: (s: Record<string, unknown>): Search => ({
    ...(typeof s["next"] === "string" ? { next: s["next"] } : {}),
  }),
  head: () => ({
    meta: [{ title: `Welcome | ${appName()}` }, { name: "robots", content: "noindex" }],
  }),
  component: Welcome,
});

// The last step for someone who signed in with a code: the details the sign-up form asks for.
function Welcome() {
  const { next } = Route.useSearch();
  const navigate = useNavigate();
  const { me, reload } = useDemo();
  const signedIn = useRequireSignIn();
  const id = useId();
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [age, setAge] = useState("");
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const target = safeNext(next);
  // A provider hands over a full name; the form asks for the first name.
  const firstName = me?.name.trim().split(/\s+/)[0] ?? "";

  useEffect(() => {
    if (me?.finished) void navigate({ href: target, replace: true });
  }, [me?.finished, navigate, target]);

  if (!signedIn || !me || me.finished) return <main id="main" className="pl-page" />;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const data = { name: nameTouched ? name : firstName, age: Number(age), consent };
    const problem = detailsProblem(data);
    if (problem) return setError(problem);
    setBusy(true);
    const res = await finishSignUp(data);
    if (!res.ok) {
      setBusy(false);
      return setError(res.error);
    }
    await reload();
    setBusy(false);
  };

  const leave = async () => {
    await signOut();
    await reload();
    void navigate({ to: "/" });
  };

  return (
    <main id="main" className="pl-page pl-signin">
      <header className="pl-pagehead">
        <h1>One last step</h1>
        <p>
          You are signed in as <strong>{me.email}</strong>. Tell us a little, and your profile can
          begin.
        </p>
      </header>
      <form className="pl-form pl-account-form" onSubmit={submit} noValidate>
        <div className="pl-inline-fields">
          <div>
            <label htmlFor={`${id}-name`}>First name</label>
            <input
              id={`${id}-name`}
              autoComplete="given-name"
              value={nameTouched ? name : firstName}
              onChange={(e) => {
                setNameTouched(true);
                setName(e.target.value);
              }}
            />
          </div>
          <div>
            <label htmlFor={`${id}-age`}>Your age (18 or older)</label>
            <input
              id={`${id}-age`}
              type="number"
              inputMode="numeric"
              min={18}
              max={120}
              value={age}
              onChange={(e) => setAge(e.target.value)}
            />
          </div>
        </div>
        <label className="pl-check pl-check-top">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>{CONSENT_TEXT}</span>
        </label>
        <TermsLine />
        <p className="pl-error" role="alert">
          {error}
        </p>
        <button type="submit" className="pl-btn pl-btn-primary pl-btn-lg" disabled={busy}>
          {busy ? "One moment" : "Continue"}
        </button>
        <p className="pl-fine">
          Not now?{" "}
          <button type="button" className="pl-linkbtn" onClick={() => void leave()}>
            Sign out
          </button>
        </p>
      </form>
    </main>
  );
}
