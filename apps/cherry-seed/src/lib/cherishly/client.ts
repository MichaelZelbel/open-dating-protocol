// The app's own Supabase project (Cherishly, eu-central-1): sign-up, sign-in and all user data.
// Not the Lovable Cloud project in src/integrations/supabase, which this app no longer uses.
//
// The URL and the publishable key are public by design: every browser gets them. What a request
// may do is decided in the database (row level security and the functions in db/migrations), never
// by keeping these secret. The secret key is never used by the app.
import { createClient, type EmailOtpType, type SupabaseClient } from "@supabase/supabase-js";

import { settings } from "@/config/settings";
import { holdAccountReturn } from "@/lib/open-dating/account-return";

// Which project this is comes from the settings (src/config/settings.ts): the server's APP_SUPABASE_*
// settings, then the build-time VITE_CHERISHLY_SUPABASE_URL and VITE_CHERISHLY_SUPABASE_PUBLISHABLE_KEY
// (the factory's test copy, harness/test-copy.sh), then the active preset. The Cherishly preset
// carries the live project, so the published site is exactly as before. The build-time names are
// Cherishly's on purpose: the checked-in .env sets VITE_SUPABASE_URL for the old Lovable Cloud
// project, and reading that name here would send the live site there.
export const backendUrl = (): string => settings().backendUrl;
export const backendKey = (): string => settings().backendKey;

// Where the browser keeps the session (local storage, essential: it keeps you signed in).
export const AUTH_STORAGE_KEY = "cherishly-auth";

let browserClient: SupabaseClient | null = null;
let arrival: string | null = null;
let checked: Promise<void> = Promise.resolve();
// an email link that came while someone was signed in here: it waits for their choice
let held: { token_hash: string; type: EmailOtpType } | null = null;
let settleHeld: (() => void) | null = null;

/**
 * The pages an email's one-time code (?token_hash=&type=) is taken on: the confirmation link
 * (/auth/confirm, also with the page to go on to in its path, src/lib/auth-next.ts) and the
 * password-reset link (/reset-password). The email templates in the Supabase dashboard link only
 * there. A code on any other page is dropped unused, so a link someone else made cannot sign this
 * browser into their account from an ordinary page.
 */
export function takesEmailLink(pathname: string): boolean {
  return (
    pathname === "/auth/confirm" ||
    pathname.startsWith("/auth/confirm/") ||
    pathname === "/reset-password"
  );
}

/** Whether this browser holds a login (read from storage, before the client has started). */
export function storedLogin(): boolean {
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return false;
    const v = JSON.parse(raw) as { access_token?: unknown; refresh_token?: unknown } | null;
    return Boolean(v && (v.access_token || v.refresh_token));
  } catch {
    return false;
  }
}

/** Takes the one-time code out of the address, keeping everything else the page was given. */
function addressWithoutCode(): URL {
  const url = new URL(window.location.href);
  url.searchParams.delete("token_hash");
  url.searchParams.delete("type");
  return url;
}

function exchange(
  client: SupabaseClient,
  link: { token_hash: string; type: EmailOtpType },
): Promise<void> {
  arrival = link.type;
  const done = (message: string | null) => {
    const url = addressWithoutCode();
    if (message === null) return window.history.replaceState(null, "", url.toString());
    // reload so the page reads the error from the address like any other failed link
    url.searchParams.set("error_description", message);
    window.location.replace(url.toString());
  };
  return client.auth
    .verifyOtp({ token_hash: link.token_hash, type: link.type })
    .then(({ error }) => done(error ? error.message : null))
    .catch(() => done("Link could not be checked"));
}

/**
 * How this page load arrived, read from the address before the client takes the session out of it:
 * "recovery" after a password-reset link, "signup" after a confirmation link, otherwise null. A link
 * that waits for the person's choice (emailLinkHeld) counts only once it is used.
 */
export function arrivedVia(): string | null {
  if (typeof window !== "undefined" && !browserClient) db();
  return arrival;
}

/** The browser's client, signed in as the person (session in local storage). */
export function db(): SupabaseClient {
  if (typeof window === "undefined") return anonClient();
  if (browserClient) return browserClient;
  // first: an answer from an account's home looks like a sign-in link to the client below
  holdAccountReturn();
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  arrival = hash.get("access_token") ? hash.get("type") : null;
  // Emails link to our own address with a one-time code (Gmail dropped mails that linked to the
  // Supabase verify address); the code is exchanged for the session here.
  const q = new URLSearchParams(window.location.search);
  const token_hash = q.get("token_hash");
  const type = q.get("type") as EmailOtpType | null;
  const link = token_hash && type ? { token_hash, type } : null;
  // read before the client starts, which may refresh or drop the stored session
  const signedIn = link ? storedLogin() : false;
  const client = createClient(backendUrl(), backendKey(), {
    auth: {
      storageKey: AUTH_STORAGE_KEY,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      // the confirmation and reset links work on any device, not only in the browser that asked
      flowType: "implicit",
    },
  });
  browserClient = client;
  if (link && !takesEmailLink(window.location.pathname)) {
    window.history.replaceState(window.history.state, "", addressWithoutCode().toString());
  } else if (link && signedIn) {
    // Someone is signed in here already: the link may be another account's, sent to sign this
    // browser into it. It is used only once the person says so (acceptEmailLink).
    held = link;
    checked = new Promise((resolve) => {
      settleHeld = resolve;
    });
  } else if (link) {
    checked = exchange(client, link);
  }
  return client;
}

/** True while an email link waits for the signed-in person to choose (see acceptEmailLink). */
export function emailLinkHeld(): boolean {
  if (typeof window !== "undefined" && !browserClient) db();
  return held !== null;
}

/** Uses the waiting email link: this browser signs in as the account the link is for. */
export function acceptEmailLink(): void {
  const link = held;
  if (!link || !browserClient) return;
  held = null;
  const settle = settleHeld;
  settleHeld = null;
  void exchange(browserClient, link).then(() => settle?.());
}

/** Drops the waiting email link unused: the account signed in here stays signed in. */
export function declineEmailLink(): void {
  if (!held) return;
  held = null;
  window.history.replaceState(window.history.state, "", addressWithoutCode().toString());
  const settle = settleHeld;
  settleHeld = null;
  settle?.();
}

/**
 * Settles once the one-time code an email link brought (?token_hash=) has been exchanged for the
 * session, or at once when the page came without one. Until then an older session may still be the
 * one signed in. A link that waits for the person's choice settles once they chose.
 */
export function emailLinkChecked(): Promise<void> {
  if (typeof window !== "undefined" && !browserClient) db();
  return checked;
}

/** A client without a session: the server (the MCP door) and server rendering. */
export function anonClient(): SupabaseClient {
  return createClient(backendUrl(), backendKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
