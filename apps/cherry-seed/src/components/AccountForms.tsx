import { appName, settings } from "@/config/settings";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import {
  resendConfirmation,
  signIn,
  signUp,
  type Done,
  type SignUpData,
} from "@/lib/cherishly/api";
import { CaptchaWidget, useCaptcha } from "@/components/Captcha";

export type { SignUpData } from "@/lib/cherishly/api";

export const CONSENT_TEXT = `I agree that ${appName()} processes my dating preferences and orientation so others can match with me. I can change or remove them at any time.`;

// Checks in the browser that mirror the database's, so a mistake is named before anything is sent.
export function signUpProblem(d: SignUpData): string | null {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email.trim())) return "Enter your email address.";
  if (d.password.length < 8) return "The password needs at least 8 characters.";
  if (d.password.length > 72) return "Keep the password under 72 characters.";
  if (!d.name.trim()) return "Tell us your first name.";
  if (d.name.trim().length > 40) return "Keep the first name under 40 characters.";
  if (!Number.isInteger(d.age) || d.age === 0) return "Enter your age.";
  if (d.age < 18) return `${appName()} is for adults: you need to be 18 or older.`;
  if (d.age > 120) return "Check your age.";
  if (!d.consent)
    return `${appName()} needs your agreement to process your preferences and orientation for matching.`;
  return null;
}

// After sign-up: the one email we send, and a way to have it sent again.
export function CheckYourEmail({ email, after }: { email: string; after?: string }) {
  const [state, setState] = useState<"idle" | "busy" | "sent" | string>("idle");
  const captcha = useCaptcha();
  const again = async () => {
    setState("busy");
    const res = await resendConfirmation(email, captcha.token);
    captcha.reset();
    setState(res.ok ? "sent" : res.error);
  };
  return (
    <div className="pl-form pl-account-form pl-check-email" role="status">
      <h2>Check your inbox</h2>
      <p>
        We sent a link to <strong>{email}</strong>. Open it to confirm your address, and you are
        signed in{after ? `, ${after}` : ""}.
      </p>
      <p className="pl-fine">
        It comes from {appName()}
        {settings().mailFrom ? `, ${settings().mailFrom}` : ""}, and can take a minute. Nothing
        there? Look in your spam folder.
      </p>
      <p className="pl-error" role="alert">
        {state !== "idle" && state !== "busy" && state !== "sent" ? state : ""}
      </p>
      <CaptchaWidget captcha={captcha} />
      <button
        type="button"
        className="pl-btn pl-btn-ghost"
        disabled={state === "busy" || state === "sent" || captcha.waiting}
        onClick={() => void again()}
      >
        {state === "sent" ? "Sent again" : state === "busy" ? "One moment" : "Send the link again"}
      </button>
    </div>
  );
}

export function SignUpForm({
  submitLabel,
  defaultName = "",
  lede,
  inviteToken,
  extraData,
  after,
}: {
  submitLabel: string;
  defaultName?: string;
  lede?: React.ReactNode;
  /** a partner's invite: they join that profile once they confirm and sign in */
  inviteToken?: string;
  /** more answers recorded on the account at sign-up (a part of the app that is not in every build) */
  extraData?: Record<string, string>;
  /** what happens once they confirm, said on the "check your inbox" panel */
  after?: string;
}) {
  const id = useId();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState(defaultName);
  const [age, setAge] = useState("");
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const captcha = useCaptcha();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const data: SignUpData = {
      email: email.trim(),
      password,
      name: name.trim(),
      age: Number(age),
      // giving an age of 18 or more is the confirmation that you are an adult
      adult: true,
      consent,
    };
    const problem = signUpProblem(data);
    if (problem) return setError(problem);
    setBusy(true);
    const res: Done<{ email: string }> = await signUp(data, inviteToken, extraData, captcha.token);
    captcha.reset();
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setSentTo(res.email);
  };

  if (sentTo) return <CheckYourEmail email={sentTo} {...(after ? { after } : {})} />;

  return (
    <form className="pl-form pl-account-form" onSubmit={submit} noValidate>
      {lede}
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
      <div>
        <label htmlFor={`${id}-pw`}>Password</label>
        <input
          id={`${id}-pw`}
          type="password"
          autoComplete="new-password"
          minLength={8}
          aria-describedby={`${id}-pw-hint`}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <p id={`${id}-pw-hint`} className="pl-fine">
          At least 8 characters.
        </p>
      </div>
      <div className="pl-inline-fields">
        <div>
          <label htmlFor={`${id}-name`}>First name</label>
          <input
            id={`${id}-name`}
            autoComplete="given-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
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
      <p className="pl-fine">
        By creating an account you accept the <a href="/terms">terms of use</a>.
      </p>
      <p className="pl-fine">
        We send you one email, to confirm your address. Read how your data is kept in the{" "}
        <a href="/privacy">privacy notice</a>.
      </p>
      <p className="pl-error" role="alert">
        {error}
      </p>
      <CaptchaWidget captcha={captcha} />
      <button
        type="submit"
        className="pl-btn pl-btn-primary pl-btn-lg"
        disabled={busy || captcha.waiting}
      >
        {busy ? "One moment" : submitLabel}
      </button>
    </form>
  );
}

export function SignInForm({ onDone }: { onDone: () => void | Promise<void> }) {
  const id = useId();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const captcha = useCaptcha();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setUnconfirmed(false);
    if (!email.trim() || !password) return setError("Enter your email and password.");
    setBusy(true);
    const res = await signIn(email, password, captcha.token);
    captcha.reset();
    setBusy(false);
    if (!res.ok) {
      setUnconfirmed(res.code === "email_not_confirmed");
      return setError(res.error);
    }
    await onDone();
  };

  if (unconfirmed) return <CheckYourEmail email={email.trim().toLowerCase()} />;

  return (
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
      <div>
        <label htmlFor={`${id}-pw`}>Password</label>
        <input
          id={`${id}-pw`}
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      <p className="pl-fine">
        Forgot it? <Link to="/forgot-password">Set a new password</Link>.
      </p>
      <p className="pl-error" role="alert">
        {error}
      </p>
      <CaptchaWidget captcha={captcha} />
      <button
        type="submit"
        className="pl-btn pl-btn-ink pl-btn-lg"
        disabled={busy || captcha.waiting}
      >
        {busy ? "One moment" : "Sign in"}
      </button>
    </form>
  );
}
