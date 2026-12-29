import { appName, settings } from "@/config/settings";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { requestPasswordReset } from "@/lib/cherishly/api";
import { CaptchaWidget, useCaptcha } from "@/components/Captcha";
import { WrongAddress } from "@/components/SentTo";

export const Route = createFileRoute("/forgot-password")({
  head: () => ({
    meta: [
      { title: `Forgot your password | ${appName()}` },
      { name: "description", content: "We send you a link to set a new password." },
    ],
  }),
  component: Forgot,
});

export function Forgot() {
  const id = useId();
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const captcha = useCaptcha();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))
      return setError("Enter your email address.");
    setBusy(true);
    const res = await requestPasswordReset(email, captcha.token);
    captcha.reset();
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setSentTo(email.trim().toLowerCase());
  };

  return (
    <main id="main" className="pl-page pl-signin">
      <header className="pl-pagehead">
        <h1>Forgot your password?</h1>
        <p>Say which email you signed up with. We send a link to set a new password.</p>
      </header>
      {sentTo ? (
        <div className="pl-form pl-account-form" role="status">
          <h2>Check your inbox</h2>
          <p>
            If there is an account for <strong>{sentTo}</strong>, a link is on its way. It works
            once, for one hour.
          </p>
          <p>
            <WrongAddress onChange={() => setSentTo(null)} />
          </p>
          <p className="pl-fine">
            It comes from {appName()}
            {settings().mailFrom ? `, ${settings().mailFrom}` : ""}. Nothing there? Look in your
            spam folder.
          </p>
        </div>
      ) : (
        <form className="pl-form pl-account-form" onSubmit={submit} noValidate>
          <div>
            <label htmlFor={`${id}-email`}>Email</label>
            <input
              id={`${id}-email`}
              type="email"
              autoComplete="email"
              inputMode="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <p className="pl-error" role="alert">
            {error}
          </p>
          <CaptchaWidget captcha={captcha} />
          <button
            type="submit"
            className="pl-btn pl-btn-ink pl-btn-lg"
            disabled={busy || captcha.waiting}
          >
            {busy ? "One moment" : "Send me a link"}
          </button>
          <p className="pl-fine">
            Remembered it? <Link to="/signin">Sign in</Link>.
          </p>
        </form>
      )}
    </main>
  );
}
