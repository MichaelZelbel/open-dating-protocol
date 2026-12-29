import { settings } from "@/config/settings";
import { useCallback, useEffect, useRef, useState } from "react";

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

type Turnstile = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id?: string) => void;
  remove: (id?: string) => void;
};
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

/** Some networks never answer for a blocked address: after this long it counts as not loaded. */
const LOAD_MS = 20_000;

let loading: Promise<void> | null = null;
/** Loads Cloudflare's script once. After a failure the next call loads it afresh. */
function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const el = document.createElement("script");
    const failed = () => {
      window.clearTimeout(timer);
      loading = null;
      el.remove();
      reject(new Error("turnstile"));
    };
    const timer = window.setTimeout(failed, LOAD_MS);
    el.src = SCRIPT;
    el.async = true;
    // a blocker may also hand over an empty file, which loads and brings nothing
    el.onload = () => {
      if (!window.turnstile) return failed();
      window.clearTimeout(timer);
      resolve();
    };
    el.onerror = failed;
    document.head.appendChild(el);
  });
  return loading;
}

/** "dark" when the page behind the widget is dark, else "light". */
function lookOf(el: HTMLElement): "light" | "dark" {
  for (let n: HTMLElement | null = el; n; n = n.parentElement) {
    const m = getComputedStyle(n).backgroundColor.match(/[\d.]+/g);
    if (!m || m.length < 3 || (m.length > 3 && Number(m[3]) === 0)) continue;
    const [r, g, b] = m.map(Number) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 110 ? "dark" : "light";
  }
  return "light";
}

export const CAPTCHA_FAILED =
  "The robot check did not finish. An ad blocker may be stopping it. Turn it off for this page, then try again.";

export type Captcha = {
  enabled: boolean;
  /** the token to send, or undefined when the check is off */
  token: string | undefined;
  /** true while a form with the check on has no token yet */
  waiting: boolean;
  failed: boolean;
  /** call after any answer from the server: a token is used once */
  reset: () => void;
  _set: (t: string | null, failed?: boolean) => void;
  _idRef: React.MutableRefObject<string | null>;
};

/** The state of one robot check. With no site key in the settings it is switched off and does nothing. */
export function useCaptcha(): Captcha {
  const enabled = Boolean(settings().turnstileSiteKey);
  const [token, setToken] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const idRef = useRef<string | null>(null);
  const _set = useCallback((t: string | null, f = false) => {
    setToken(t);
    setFailed(f);
  }, []);
  const reset = useCallback(() => {
    setToken(null);
    setFailed(false);
    if (idRef.current) window.turnstile?.reset(idRef.current);
  }, []);
  return {
    enabled,
    token: enabled ? (token ?? undefined) : undefined,
    waiting: enabled && !token,
    failed,
    reset,
    _set,
    _idRef: idRef,
  };
}

/**
 * Cloudflare Turnstile in managed mode. Renders nothing when the check is off. `action` names the
 * form the check is solved for (Turnstile hands it back when the server verifies the token, and the
 * waitlist function only takes its own); the Supabase Auth forms pass none and stay as they were.
 * The form's button waits for the check, so a check that failed can be tried again right here.
 */
export function CaptchaWidget({ captcha, action }: { captcha: Captcha; action?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const { enabled, _set, _idRef } = captcha;
  // counts the tries: each one puts a fresh check in the box
  const [attempt, setAttempt] = useState(0);
  const [trying, setTrying] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!enabled || !el) return;
    let gone = false;
    // every answer ends the try, in the same moment as it is shown
    const answer = (t: string | null, failed = false) => {
      setTrying(false);
      _set(t, failed);
    };
    loadScript().then(
      () => {
        if (gone || !window.turnstile) return;
        _idRef.current = window.turnstile.render(el, {
          sitekey: settings().turnstileSiteKey,
          size: "flexible",
          theme: lookOf(el),
          ...(action ? { action } : {}),
          callback: (t: string) => answer(t),
          "expired-callback": () => {
            answer(null, true);
            window.turnstile?.reset(_idRef.current ?? undefined);
          },
          "error-callback": () => {
            answer(null, true);
            window.turnstile?.reset(_idRef.current ?? undefined);
            return true;
          },
        });
      },
      () => answer(null, true),
    );
    return () => {
      gone = true;
      if (_idRef.current) window.turnstile?.remove(_idRef.current);
      _idRef.current = null;
    };
  }, [enabled, action, attempt, _set, _idRef]);
  if (!enabled) return null;
  return (
    <div className="pl-captcha" style={{ maxWidth: "100%", minHeight: 65 }}>
      <div ref={box} />
      {captcha.failed && (
        <p className="pl-error" role="alert">
          {CAPTCHA_FAILED}
        </p>
      )}
      {captcha.failed || trying ? (
        <button
          type="button"
          className="pl-btn pl-btn-ghost pl-btn-sm"
          disabled={trying}
          onClick={() => {
            setTrying(true);
            _set(null);
            setAttempt((n) => n + 1);
          }}
        >
          {trying ? "Trying again\u2026" : "Try again"}
        </button>
      ) : null}
    </div>
  );
}
