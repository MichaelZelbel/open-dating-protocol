import { appName, PROVIDER_LABEL, settings, type SignInProvider } from "@/config/settings";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import {
  requestSignInCode,
  signInWithProvider,
  resendConfirmation,
  signIn,
  signUp,
  verifySignInCode,
  type Done,
  type SignUpData,
} from "@/lib/cherishly/api";
import { CaptchaWidget, useCaptcha } from "@/components/Captcha";
import { SentTo, useResendWait } from "@/components/SentTo";
import { useHydrated } from "@/lib/hydrated";
import { PasswordField, useBreachCheck } from "@/components/PasswordField";
import {
  AdultsOnly,
  BirthDateFields,
  NO_BIRTH_DATE,
  type BirthDateValue,
} from "@/components/BirthDateFields";
import { BREACHED, passwordLengthProblem } from "@/lib/password";
import { minorRemembered, readBirthDate, rememberMinor, type BirthDate } from "@/lib/birth-date";
import { signInButtons, signUpData } from "@/extensions/registry";

export type { SignUpData } from "@/lib/cherishly/api";

export const CONSENT_TEXT = `I agree that ${appName()} processes my dating preferences and orientation so others can match with me. I can change or remove them at any time.`;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Checks in the browser that mirror the database's, so a mistake is named before anything is sent.
export function detailsProblem(d: {
  name: string;
  birth: BirthDate;
  consent: boolean;
}): string | null {
  if (!d.name.trim()) return "Tell us your first name.";
  if (d.name.trim().length > 40) return "Keep the first name under 40 characters.";
  if (!d.birth.ok) return d.birth.problem;
  if (!d.consent)
    return `${appName()} needs your agreement to process your preferences and orientation for matching.`;
  return null;
}

export function signUpProblem(d: {
  email: string;
  password: string;
  name: string;
  birth: BirthDate;
  consent: boolean;
}): string | null {
  if (!EMAIL_PATTERN.test(d.email.trim())) return "Enter your email address.";
  const pw = passwordLengthProblem(d.password);
  if (pw) return pw;
  return detailsProblem(d);
}

const PROVIDER_MARKS: Record<SignInProvider, { mark: React.ReactNode }> = {
  google: {
    mark: (
      <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true" focusable="false">
        <path
          fill="#4285F4"
          d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z"
        />
        <path
          fill="#34A853"
          d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z"
        />
        <path
          fill="#FBBC05"
          d="M3.97 10.72A5.4 5.4 0 0 1 3.68 9c0-.6.1-1.18.29-1.72V4.95H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.05l3.01-2.33z"
        />
        <path
          fill="#EA4335"
          d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z"
        />
      </svg>
    ),
  },
  discord: {
    mark: (
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
        <path
          fill="#fff"
          d="M20.32 4.37A19.8 19.8 0 0 0 15.43 2.9l-.23.46c-1.77-.27-3.52-.27-5.27 0l-.24-.46a19.7 19.7 0 0 0-4.9 1.47C1.7 9.06.86 13.63 1.28 18.14a19.9 19.9 0 0 0 6.01 3.03l.97-1.57a12.9 12.9 0 0 1-1.53-.73l.38-.29c2.95 1.38 6.15 1.38 9.07 0l.38.29c-.49.29-1 .53-1.53.73l.97 1.57a19.8 19.8 0 0 0 6.01-3.03c.5-5.23-.85-9.76-3.39-13.77zM8.52 15.37c-1.18 0-2.15-1.08-2.15-2.42s.95-2.42 2.15-2.42 2.17 1.09 2.15 2.42c0 1.34-.95 2.42-2.15 2.42zm6.96 0c-1.18 0-2.15-1.08-2.15-2.42s.95-2.42 2.15-2.42 2.17 1.09 2.15 2.42c0 1.34-.95 2.42-2.15 2.42z"
        />
      </svg>
    ),
  },
};

// "Continue with ..." for each provider the setting names, above the email forms. Nothing when none.
export function ProviderButtons({ next }: { next: string }) {
  const [problem, setProblem] = useState("");
  const providers = settings().signInProviders;
  const more = signInButtons();
  if (!providers.length && !more.length) return null;
  const go = async (provider: SignInProvider) => {
    setProblem("");
    const res = await signInWithProvider(provider, next);
    if (!res.ok) setProblem(res.error);
  };
  return (
    <div className="pl-providers">
      {providers.map((p) => (
        <button
          key={p}
          type="button"
          className={`pl-provider pl-provider-${p}`}
          onClick={() => void go(p)}
        >
          {PROVIDER_MARKS[p].mark}
          <span>Continue with {PROVIDER_LABEL[p]}</span>
        </button>
      ))}
      {more.map((Button, i) => (
        <Button key={`more-${i}`} next={next} />
      ))}
      {problem ? (
        <p className="pl-error" role="alert">
          {problem}
        </p>
      ) : null}
      <p className="pl-fine pl-providers-or">or use your email</p>
    </div>
  );
}

export function TermsLine() {
  return (
    <p className="pl-fine">
      By continuing you accept the <a href="/terms">terms of use</a>.
    </p>
  );
}

// After sign-up: the one email we send, a way to have it sent again, and the way back when the
// address is wrong.
export function CheckYourEmail({
  email,
  onChange,
  after,
  next,
}: {
  email: string;
  /** the address is wrong: back to the form */
  onChange: () => void;
  after?: string;
  /** the page the link leads on to, as with the first email */
  next?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [wait, startWait] = useResendWait();
  const captcha = useCaptcha();
  const again = async () => {
    setBusy(true);
    setError("");
    const res = await resendConfirmation(email, captcha.token, next);
    captcha.reset();
    setBusy(false);
    if (!res.ok) return setError(res.error);
    startWait();
  };
  return (
    <div className="pl-form pl-account-form pl-check-email" role="status">
      <h2>Check your inbox</h2>
      <SentTo email={email} onChange={onChange} />
      <p>
        Open the link in that email to confirm your address, and you are signed in
        {after ? `, ${after}` : ""}.
      </p>
      <p className="pl-fine">
        It comes from {appName()}
        {settings().mailFrom ? `, ${settings().mailFrom}` : ""}, and can take a minute. Nothing
        there? Look in your spam folder.
      </p>
      <p className="pl-error" role="alert">
        {error}
      </p>
      <CaptchaWidget captcha={captcha} />
      {/* no seconds counting down here: this box is read out, and so would be every second */}
      {wait > 0 ? <p>Sent again. In a minute you can ask for one more.</p> : null}
      <button
        type="button"
        className="pl-btn pl-btn-ghost"
        disabled={busy || wait > 0 || captcha.waiting}
        onClick={() => void again()}
      >
        {busy ? "One moment" : "Send the link again"}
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
  next,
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
  /** the page the confirmation link leads on to (a result they asked to keep, say) */
  next?: string;
}) {
  const id = useId();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState(defaultName);
  const [dob, setDob] = useState<BirthDateValue>(NO_BIRTH_DATE);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  // a date under 18 was given in this browser lately (read after the first render: no storage on the server)
  const [minor, setMinor] = useState(false);
  const captcha = useCaptcha();
  // the buttons wait until the page can act on them (see useHydrated)
  const hydrated = useHydrated();
  const breach = useBreachCheck(password);
  useEffect(() => setMinor(minorRemembered()), []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const birth = readBirthDate(dob.day, dob.month, dob.year);
    if (!birth.ok && birth.minor) {
      rememberMinor();
      return setMinor(true);
    }
    const problem = signUpProblem({ email, password, name, birth, consent });
    if (problem || !birth.ok) return setError(problem ?? "");
    const data: SignUpData = {
      email: email.trim(),
      password,
      name: name.trim(),
      birth_date: birth.iso,
      consent,
    };
    setBusy(true);
    if (await breach.check()) {
      setBusy(false);
      return setError(BREACHED);
    }
    const res: Done<{ email: string }> = await signUp(
      data,
      inviteToken,
      { ...signUpData(), ...extraData },
      captcha.token,
      next,
    );
    captcha.reset();
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setSentTo(res.email);
  };

  if (sentTo)
    return (
      <CheckYourEmail
        email={sentTo}
        onChange={() => setSentTo(null)}
        {...(after ? { after } : {})}
        {...(next ? { next } : {})}
      />
    );
  if (minor) return <AdultsOnly />;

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
      <PasswordField
        label="Password"
        value={password}
        onChange={setPassword}
        breached={breach.breached}
      />
      <div>
        <label htmlFor={`${id}-name`}>First name</label>
        <input
          id={`${id}-name`}
          autoComplete="given-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <BirthDateFields value={dob} onChange={setDob} />
      <label className="pl-check pl-check-top">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        <span>{CONSENT_TEXT}</span>
      </label>
      <TermsLine />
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
        disabled={!hydrated || busy || captcha.waiting}
      >
        {busy ? "One moment" : submitLabel}
      </button>
    </form>
  );
}


// Sign in with a six-digit code sent by email: no password to remember. A new address gets an
// account that still has to be finished on /welcome. `next` is where a confirmation link sent from
// here leads on to (a new address is also sent Supabase's confirmation email).
export function SignInWithCode({
  onDone,
  next,
  onCodeSent,
}: {
  onDone: () => void | Promise<void>;
  next?: string;
  /** the page may drop what it said before the code was asked for */
  onCodeSent?: () => void;
}) {
  const id = useId();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [wait, startWait] = useResendWait();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const captcha = useCaptcha();
  // the buttons wait until the page can act on them (see useHydrated)
  const hydrated = useHydrated();


  const send = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setError("");
    if (!EMAIL_PATTERN.test(email.trim())) return setError("Enter your email address.");
    setBusy(true);
    const res = await requestSignInCode(email, captcha.token, next);
    captcha.reset();
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setSent(true);
    startWait();
    onCodeSent?.();
  };

  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    const res = await verifySignInCode(email, code);
    setBusy(false);
    if (!res.ok) return setError(res.error);
    await onDone();
  };

  if (!sent)
    return (
      <form className="pl-form pl-account-form" onSubmit={send} noValidate>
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
        <p className="pl-fine">We email you a six-digit code. No password needed.</p>
        <p className="pl-error" role="alert">
          {error}
        </p>
        <CaptchaWidget captcha={captcha} />
        <button
          type="submit"
          className="pl-btn pl-btn-ink pl-btn-lg"
          disabled={!hydrated || busy || captcha.waiting}
        >
          {busy ? "One moment" : "Email me a code"}
        </button>
      </form>
    );

  return (
    <form className="pl-form pl-account-form" onSubmit={verify} noValidate>
      <SentTo
        email={email.trim().toLowerCase()}
        onChange={() => {
          setSent(false);
          setCode("");
          setError("");
        }}
      />
      <p>
        The email has a six-digit code. It can take a minute. Nothing there? Look in your spam
        folder.
      </p>
      <div>
        <label htmlFor={`${id}-code`}>Code</label>
        <input
          id={`${id}-code`}
          autoComplete="one-time-code"
          inputMode="numeric"
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
      </div>
      <p className="pl-error" role="alert">
        {error}
      </p>
      <button type="submit" className="pl-btn pl-btn-ink pl-btn-lg" disabled={busy}>
        {busy ? "One moment" : "Sign in"}
      </button>
      <CaptchaWidget captcha={captcha} />
      {wait > 0 ? (
        <p className="pl-fine">You can ask for a new code in {wait} s.</p>
      ) : (
        <button
          type="button"
          className="pl-btn pl-btn-ghost"
          disabled={busy || captcha.waiting}
          onClick={() => void send()}
        >
          Send a new code
        </button>
      )}
    </form>
  );
}

export function SignInForm({
  onDone,
  next,
  codeOnly = false,
  startWithCode = true,
  onCodeSent,
}: {
  onDone: () => void | Promise<void>;
  /** where a confirmation link sent from here leads on to */
  next?: string;
  /** only the emailed code, no password: for a fresh sign-in a password cannot give */
  codeOnly?: boolean;
  /**
   * open on the emailed code, with "Sign in with a password instead" one tap away. The default
   * (0.8.6): a person who saved a Together Test result has an account with no password, and the
   * password form asked them for something they never had. Pass false only where a password is
   * what people have.
   */
  startWithCode?: boolean;
  /** the emailed code was sent */
  onCodeSent?: () => void;
}) {
  const id = useId();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [withCode, setWithCode] = useState(codeOnly || startWithCode);
  const captcha = useCaptcha();
  // the buttons wait until the page can act on them (see useHydrated)
  const hydrated = useHydrated();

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

  if (unconfirmed)
    return (
      <CheckYourEmail
        email={email.trim().toLowerCase()}
        onChange={() => {
          setUnconfirmed(false);
          setError("");
        }}
        {...(next ? { next } : {})}
      />
    );

  if (withCode || codeOnly)
    return (
      <>
        <SignInWithCode onDone={onDone} {...(next ? { next } : {})} {...(onCodeSent ? { onCodeSent } : {})} />
        {codeOnly ? null : (
          <p className="pl-fine">
            <button
              type="button"
              className="pl-linkbtn"
              disabled={!hydrated}
              onClick={() => setWithCode(false)}
            >
              Sign in with a password instead
            </button>
          </p>
        )}
      </>
    );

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
        disabled={!hydrated || busy || captcha.waiting}
      >
        {busy ? "One moment" : "Sign in"}
      </button>
      <p className="pl-fine">
        <button
          type="button"
          className="pl-linkbtn"
          disabled={!hydrated}
          onClick={() => setWithCode(true)}
        >
          Email me a code instead
        </button>
      </p>
    </form>
  );
}
