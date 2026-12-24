import { useCallback, useEffect, useId, useState } from "react";
import {
  PASSWORD_HINT,
  PASSWORD_MIN,
  passwordBreached,
  passwordLengthProblem,
  passwordLevel,
  passwordStatus,
} from "@/lib/password";

/**
 * Whether the password is known from a data breach, asked once the length is right and the person
 * has stopped typing for a moment; `check` asks at once (on submit) and reuses an answer it has.
 */
export function useBreachCheck(pw: string) {
  const [result, setResult] = useState<{ pw: string; breached: boolean } | null>(null);
  useEffect(() => {
    if (passwordLengthProblem(pw)) return;
    let live = true;
    const t = window.setTimeout(() => {
      void passwordBreached(pw).then((breached) => {
        if (live) setResult({ pw, breached });
      });
    }, 600);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [pw]);
  const check = useCallback(async () => {
    if (result?.pw === pw) return result.breached;
    const breached = await passwordBreached(pw);
    setResult({ pw, breached });
    return breached;
  }, [pw, result]);
  return { breached: result?.pw === pw && result.breached, check };
}

function Eye({ crossed }: { crossed: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="22"
      height="22"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
      {crossed ? <path d="M4 4l16 16" /> : null}
    </svg>
  );
}

/**
 * A field where someone sets a password: the eye shows what they typed, a bar goes from grey
 * (empty) to amber (the rule is not met yet) to green (it is), and the hint and a short status line
 * say the rule in words. `visible` and `onVisibleChange` let a second field follow the same eye.
 */
export function PasswordField({
  label,
  value,
  onChange,
  breached = false,
  visible: shown,
  onVisibleChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  /** known from a data breach (useBreachCheck) */
  breached?: boolean;
  visible?: boolean;
  onVisibleChange?: (v: boolean) => void;
}) {
  const id = useId();
  const [own, setOwn] = useState(false);
  const visible = shown ?? own;
  const toggle = () => (onVisibleChange ?? setOwn)(!visible);
  const level = passwordLevel(value, breached);
  const typed = Array.from(value).length;
  const fill =
    level === "ok" ? 100 : level === "empty" ? 0 : Math.min(90, (typed / PASSWORD_MIN) * 90);
  return (
    <div className="pl-pw">
      <label htmlFor={`${id}-pw`}>{label}</label>
      <div className="pl-pw-box">
        <input
          id={`${id}-pw`}
          type={visible ? "text" : "password"}
          autoComplete="new-password"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-describedby={`${id}-hint ${id}-status`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          className="pl-pw-eye"
          aria-label="Show password"
          aria-pressed={visible}
          aria-controls={`${id}-pw`}
          onClick={toggle}
        >
          <Eye crossed={visible} />
        </button>
      </div>
      <div className="pl-pw-meter" data-level={level} aria-hidden="true">
        <span style={{ width: `${fill}%` }} />
      </div>
      <p id={`${id}-hint`} className="pl-fine pl-pw-hint">
        {PASSWORD_HINT}
      </p>
      <p id={`${id}-status`} className="pl-fine pl-pw-status" aria-live="polite">
        {passwordStatus(value, breached)}
      </p>
    </div>
  );
}

/** The second "the same again" field: no bar and no hint, the eye of the first one. */
export function PasswordAgainField({
  label,
  value,
  onChange,
  visible,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  visible: boolean;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={`${id}-pw2`}>{label}</label>
      <input
        id={`${id}-pw2`}
        type={visible ? "text" : "password"}
        autoComplete="new-password"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
