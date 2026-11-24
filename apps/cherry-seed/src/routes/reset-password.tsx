import { appName } from "@/config/settings";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { setNewPassword } from "@/lib/cherishly/api";
import { arrivedVia, db } from "@/lib/cherishly/client";
import { linkErrorOf } from "@/lib/auth-links";
import { useDemo } from "@/state/demo";

// Where the reset email's link lands: the link signs the person in for this one purpose, and here
// they choose the new password.
export const Route = createFileRoute("/reset-password")({
  head: () => ({
    meta: [{ title: `Set a new password | ${appName()}` }, { name: "robots", content: "noindex" }],
  }),
  component: Reset,
});

function Reset() {
  const id = useId();
  const navigate = useNavigate();
  const { me, ready, notify } = useDemo();
  const [linkError, setLinkError] = useState<string | null>(null);
  const [waited, setWaited] = useState(false);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // Only a session that came from a reset link may set a new password here; any other signed-in
  // session is sent to "Forgot your password?" instead.
  const [recovery, setRecovery] = useState(false);

  useEffect(() => {
    setLinkError(linkErrorOf(window.location.hash, window.location.search));
    setRecovery(arrivedVia() === "recovery");
    const { data } = db().auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") setRecovery(true);
    });
    const t = window.setTimeout(() => setWaited(true), 5000);
    return () => {
      window.clearTimeout(t);
      data.subscription.unsubscribe();
    };
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (password.length < 8) return setError("The password needs at least 8 characters.");
    if (password.length > 72) return setError("Keep the password under 72 characters.");
    if (password !== again) return setError("The two passwords are not the same.");
    setBusy(true);
    const res = await setNewPassword(password);
    setBusy(false);
    if (!res.ok) return setError(res.error);
    notify("Your new password is set.");
    void navigate({ to: "/browse" });
  };

  if (me && !recovery && !linkError) {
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
        <div className="pl-loading" aria-busy="true">
          <p>Opening the link&hellip;</p>
        </div>
      </main>
    );
  }

  return (
    <main id="main" className="pl-page pl-signin">
      <header className="pl-pagehead">
        <h1>Set a new password</h1>
        <p>For {me.email}. At least 8 characters.</p>
      </header>
      <form className="pl-form pl-account-form" onSubmit={submit} noValidate>
        <div>
          <label htmlFor={`${id}-pw`}>New password</label>
          <input
            id={`${id}-pw`}
            type="password"
            autoComplete="new-password"
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor={`${id}-pw2`}>The same again</label>
          <input
            id={`${id}-pw2`}
            type="password"
            autoComplete="new-password"
            minLength={8}
            value={again}
            onChange={(e) => setAgain(e.target.value)}
          />
        </div>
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
