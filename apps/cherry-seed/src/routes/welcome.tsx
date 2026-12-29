import { appName } from "@/config/settings";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { CONSENT_TEXT, TermsLine, detailsProblem } from "@/components/AccountForms";
import {
  AdultsOnly,
  BirthDateFields,
  NO_BIRTH_DATE,
  type BirthDateValue,
} from "@/components/BirthDateFields";
import { minorRemembered, readBirthDate, rememberMinor } from "@/lib/birth-date";
import { finishSignUp, signOut } from "@/lib/cherishly/api";
import { safeNext } from "@/lib/auth-next";
import { ACCOUNT_PAGE } from "@/lib/open-dating/account-return";
import { StillLoading } from "@/components/StillLoading";
import { useDemo, useRequireSignIn } from "@/state/demo";

type Search = { next?: string };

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
  const [dob, setDob] = useState<BirthDateValue>(NO_BIRTH_DATE);
  const [consent, setConsent] = useState(false);
  // a date under 18 was given in this browser lately
  const [minor, setMinor] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const target = safeNext(next) ?? "/browse";
  // They are bringing a dating account they already have: the profile is not begun here.
  const bringsAccount = next === ACCOUNT_PAGE;
  // A provider hands over a full name; the form asks for the first name.
  const firstName = me?.name.trim().split(/\s+/)[0] ?? "";

  useEffect(() => {
    if (me?.finished) void navigate({ href: target, replace: true });
  }, [me?.finished, navigate, target]);
  useEffect(() => setMinor(minorRemembered()), []);

  const leave = async () => {
    await signOut();
    await reload();
    void navigate({ to: "/" });
  };

  if (!signedIn || !me)
    return (
      <main id="main" className="pl-page">
        <StillLoading>One moment&hellip;</StillLoading>
      </main>
    );
  if (me.finished) return <main id="main" className="pl-page" />;
  if (minor)
    return (
      <main id="main" className="pl-page pl-signin">
        <AdultsOnly />
        <p className="pl-fine">
          <button type="button" className="pl-linkbtn" onClick={() => void leave()}>
            Sign out
          </button>
        </p>
      </main>
    );

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const birth = readBirthDate(dob.day, dob.month, dob.year);
    if (!birth.ok && birth.minor) {
      rememberMinor();
      return setMinor(true);
    }
    const chosen = nameTouched ? name : firstName;
    const problem = detailsProblem({ name: chosen, birth, consent });
    if (problem || !birth.ok) return setError(problem ?? "");
    setBusy(true);
    const res = await finishSignUp({ name: chosen, birth_date: birth.iso, consent });
    if (!res.ok) {
      setBusy(false);
      return setError(res.error);
    }
    await reload();
    setBusy(false);
  };

  return (
    <main id="main" className="pl-page pl-signin">
      <header className="pl-pagehead">
        <h1>One last step</h1>
        <p>
          {me.email ? (
            <>
              You are signed in as <strong>{me.email}</strong>.{" "}
            </>
          ) : null}
          {bringsAccount
            ? `We ask for your first name and your date of birth because only adults may use ${appName()}, and we need to know what to call you.`
            : "Tell us a little, and your profile can begin."}
        </p>
      </header>
      <form className="pl-form pl-account-form" onSubmit={submit} noValidate>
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
        <BirthDateFields value={dob} onChange={setDob} />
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
