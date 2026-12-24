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

let loading: Promise<void> | null = null;
function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const el = document.createElement("script");
    el.src = SCRIPT;
    el.async = true;
    el.onload = () => resolve();
    el.onerror = () => {
      loading = null;
      reject(new Error("turnstile"));
    };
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

export const CAPTCHA_FAILED = "The robot check did not finish. Try again.";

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
 */
export function CaptchaWidget({ captcha, action }: { captcha: Captcha; action?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const { enabled, _set, _idRef } = captcha;
  useEffect(() => {
    const el = box.current;
    if (!enabled || !el) return;
    let gone = false;
    loadScript().then(
      () => {
        if (gone || !window.turnstile) return;
        _idRef.current = window.turnstile.render(el, {
          sitekey: settings().turnstileSiteKey,
          size: "flexible",
          theme: lookOf(el),
          ...(action ? { action } : {}),
          callback: (t: string) => _set(t),
          "expired-callback": () => {
            _set(null, true);
            window.turnstile?.reset(_idRef.current ?? undefined);
          },
          "error-callback": () => {
            _set(null, true);
            window.turnstile?.reset(_idRef.current ?? undefined);
            return true;
          },
        });
      },
      () => _set(null, true),
    );
    return () => {
      gone = true;
      if (_idRef.current) window.turnstile?.remove(_idRef.current);
      _idRef.current = null;
    };
  }, [enabled, action, _set, _idRef]);
  if (!enabled) return null;
  return (
    <div className="pl-captcha" style={{ maxWidth: "100%", minHeight: 65 }}>
      <div ref={box} />
      {captcha.failed && (
        <p className="pl-error" role="alert">
          {CAPTCHA_FAILED}
        </p>
      )}
    </div>
  );
}
