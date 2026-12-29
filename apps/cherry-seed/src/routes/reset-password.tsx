import { appName } from "@/config/settings";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { PasswordAgainField, PasswordField, useBreachCheck } from "@/components/PasswordField";
import { SwitchAccountQuestion } from "@/components/SwitchAccountQuestion";
import { setNewPassword } from "@/lib/cherishly/api";
import {
  acceptEmailLink,
  declineEmailLink,
  emailLinkChecked,
  emailLinkHeld,
} from "@/lib/cherishly/client";
import { useLoginId } from "@/lib/cherishly/use-login-id";
import { linkErrorOf } from "@/lib/auth-links";
import { BREACHED, passwordLengthProblem } from "@/lib/password";
import { useDemo } from "@/state/demo";
import { StillLoading } from "@/components/StillLoading";

// Where the reset email's link lands: the link signs the person in for this one purpose, and here
// they choose the new password.
export const Route = createFileRoute("/reset-password")({
  head: () => ({
    meta: [{ title: `Set a new password | ${appName()}` }, { name: "robots", content: "noindex" }],
  }),
  component: Reset,
});

function Reset() {
  const navigate = useNavigate();
  const { me, ready, notify } = useDemo();
  const loginId = useLoginId();
  const [linkError, setLinkError] = useState(false);
  const [waited, setWaited] = useState(false);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [visible, setVisible] = useState(false);
  const breach = useBreachCheck(password);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // Only a session that came from a reset link may set a new password here; any other signed-in
  // session is sent to "Forgot your password?" instead.
  const [recoveryAccount, setRecoveryAccount] = useState<string | null>(null);
  const recovery = Boolean(recoveryAccount && recoveryAccount === loginId);
  // the link came while someone was signed in here: it waits until they say which account they want
  const [held, setHeld] = useState(false);
  const [opening, setOpening] = useState(true);

  useEffect(() => {
    setLinkError(Boolean(linkErrorOf(window.location.hash, window.location.search)));
    setHeld(emailLinkHeld());
    let active = true;
    void emailLinkChecked().then((result) => {
      if (!active) return;
      if (result === "failed") setLinkError(true);
      else if (result?.type === "recovery") setRecoveryAccount(result.accountId);
      setOpening(false);
    });
    const t = window.setTimeout(() => setWaited(true), 5000);
    return () => {
      active = false;
      window.clearTimeout(t);
    };
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recovery || !recoveryAccount) return;
    setError("");
    const problem = passwordLengthProblem(password);
    if (problem) return setError(problem);
    if (password !== again) return setError("The two passwords are not the same.");
    setBusy(true);
    if (await breach.check()) {
      setBusy(false);
      return setError(BREACHED);
    }
    const res = await setNewPassword(password, recoveryAccount);
    setBusy(false);
    if (!res.ok) return setError(res.error);
    notify("Your new password is set.");
    void navigate({ to: "/browse" });
  };

  if (held)
    return (
      <SwitchAccountQuestion
        link="reset"
        onContinue={() => {
          setHeld(false);
          setOpening(true);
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
  if (me && !recovery && !linkError && !opening && loginId !== undefined) {
    return (
      <main id="main" className="pl-page pl-signin">
        <div className="pl-empty">
          <h1>A new password is set from your email.</h1>
          <p>
            For your safety, {appName()} changes a password only from a link we send to {me.email}.
            It works once, for one hour.
          </p>
          <Link to="/forgot-password" className="pl-btn pl-btn-ink">
            Send me the link
          </Link>
        </div>
      </main>
    );
  }

  if (linkError || (!me && ready && waited)) {
    return (
      <main id="main" className="pl-page pl-signin">
        <div className="pl-empty">
          <h1>This link does not work any more.</h1>
          <p>It was used already, or it is more than an hour old. Ask for a new one.</p>
          <Link to="/forgot-password" className="pl-btn pl-btn-ink">
            Send me a new link
          </Link>
        </div>
      </main>
    );
  }

  if (!me || !recovery) {
    return (
      <main id="main" className="pl-page">
        <StillLoading>Opening the link&hellip;</StillLoading>
      </main>
    );
  }

  return (
    <main id="main" className="pl-page pl-signin">
      <header className="pl-pagehead">
        <h1>Set a new password</h1>
        <p>For {me.email}.</p>
      </header>
      <form className="pl-form pl-account-form" onSubmit={submit} noValidate>
        <PasswordField
          label="New password"
          value={password}
          onChange={setPassword}
          breached={breach.breached}
          visible={visible}
          onVisibleChange={setVisible}
        />
        <PasswordAgainField
          label="The same again"
          value={again}
          onChange={setAgain}
          visible={visible}
        />
        <p className="pl-error" role="alert">
          {error}
        </p>
        <button type="submit" className="pl-btn pl-btn-primary pl-btn-lg" disabled={busy}>
          {busy ? "One moment" : "Save the new password"}
        </button>
      </form>
    </main>
  );
}
