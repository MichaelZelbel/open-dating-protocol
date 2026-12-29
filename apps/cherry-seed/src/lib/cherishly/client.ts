// The app's own Supabase project (Cherishly, eu-central-1): sign-up, sign-in and all user data.
// Not the Lovable Cloud project in src/integrations/supabase, which this app no longer uses.
//
// The URL and the publishable key are public by design: every browser gets them. What a request
// may do is decided in the database (row level security and the functions in db/migrations), never
// by keeping these secret. The secret key is never used by the app.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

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
type EmailLinkType = "signup" | "recovery";
type EmailLink = { token_hash: string; type: EmailLinkType };
export type EmailLinkResult = { type: EmailLinkType; accountId: string } | "failed" | null;
let checked: Promise<EmailLinkResult> = Promise.resolve(null);
let providerChecked: Promise<boolean> | null = null;
// an email link that came while someone was signed in here: it waits for their choice
let held: EmailLink | null = null;
let settleHeld: ((result: EmailLinkResult) => void) | null = null;

/**
 * The pages an email's one-time code (?token_hash=&type=) is taken on: the confirmation link
 * (/auth/confirm, also with the page to go on to in its path, src/lib/auth-next.ts) and the
 * password-reset link (/reset-password). The email templates in the Supabase dashboard link only
 * there. A code on any other page is dropped unused, so a link someone else made cannot sign this
 * browser into their account from an ordinary page.
 */
export function takesEmailLink(pathname: string): boolean {
  return emailLinkType(pathname) !== null;
}

function emailLinkType(pathname: string): EmailLinkType | null {
  const path = pathname.replace(/\/$/, "");
  if (path === "/reset-password") return "recovery";
  if (/^\/auth\/confirm(?:\/[A-Za-z0-9_-]+)?$/.test(path)) return "signup";
  return null;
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

async function exchange(client: SupabaseClient, link: EmailLink): Promise<EmailLinkResult> {
  try {
    const { data, error } = await client.auth.verifyOtp(link);
    const accountId = data.session?.user.id;
    return error || !accountId ? "failed" : { type: link.type, accountId };
  } catch {
    return "failed";
  }
}

async function exchangeProvider(client: SupabaseClient, code: string): Promise<boolean> {
  try {
    const { data, error } = await client.auth.exchangeCodeForSession(code);
    return !error && Boolean(data.session);
  } catch {
    return false;
  }
}

/** The browser's client, signed in as the person (session in local storage). */
export function db(): SupabaseClient {
  if (typeof window === "undefined") return anonClient();
  if (browserClient) return browserClient;
  // first: an answer from an account's home looks like a sign-in link to the client below
  holdAccountReturn();
  const url = new URL(window.location.href);
  const q = url.searchParams;
  const hash = new URLSearchParams(url.hash.slice(1));
  const tokenHash = q.get("token_hash");
  const type = emailLinkType(url.pathname);
  const link = tokenHash && type && q.get("type") === type ? { token_hash: tokenHash, type } : null;
  const providerReturn = url.pathname.replace(/\/$/, "") === "/signin";
  const providerCode = providerReturn ? q.get("code") : null;
  const legacySession = hash.has("access_token") || hash.has("refresh_token");
  // Keep credentials out of the address while a link is checked or waits for the person's choice.
  if (q.has("token_hash") || (providerReturn && q.has("code")) || legacySession) {
    if (q.has("token_hash")) {
      q.delete("token_hash");
      q.delete("type");
    }
    if (providerReturn) q.delete("code");
    if (legacySession) url.hash = "";
    window.history.replaceState(window.history.state, "", url);
  }
  // read before the client starts, which may refresh or drop the stored session
  const signedIn = link ? storedLogin() : false;
  const client = createClient(backendUrl(), backendKey(), {
    auth: {
      storageKey: AUTH_STORAGE_KEY,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      // Providers need the verifier in the browser that started sign-in. Email links still work
      // on any device because we verify their one-time token hashes separately.
      flowType: "pkce",
    },
  });
  browserClient = client;
  if (link && signedIn) {
    // Someone is signed in here already: the link may be another account's, sent to sign this
    // browser into it. It is used only once the person says so (acceptEmailLink).
    held = link;
    checked = new Promise((resolve) => {
      settleHeld = resolve;
    });
  } else if (link) {
    checked = exchange(client, link);
  } else if (type && (tokenHash !== null || legacySession)) {
    checked = Promise.resolve("failed");
  }
  if (providerCode) providerChecked = exchangeProvider(client, providerCode);
  else if (providerReturn && (providerCode !== null || legacySession))
    providerChecked = Promise.resolve(false);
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
  void exchange(browserClient, link).then((result) => settle?.(result));
}

/** Drops the waiting email link unused: the account signed in here stays signed in. */
export function declineEmailLink(): void {
  if (!held) return;
  held = null;
  const settle = settleHeld;
  settleHeld = null;
  settle?.(null);
}

/**
 * Settles once the one-time code an email link brought (?token_hash=) has been exchanged for the
 * session, or at once when the page came without one. Until then an older session may still be the
 * one signed in. A link that waits for the person's choice settles once they chose.
 */
export function emailLinkChecked(): Promise<EmailLinkResult> {
  if (typeof window !== "undefined" && !browserClient) db();
  return checked;
}

/** A provider return is exchanged before the page asks which account is signed in. */
export function providerLinkChecked(): Promise<boolean> | null {
  if (typeof window !== "undefined" && !browserClient) db();
  return providerChecked;
}

/** The sign-in page has handled this load's callback. Later visits should not handle it again. */
export function providerLinkHandled(): void {
  providerChecked = null;
}

/** A client with no shared session: server calls, rendering, and an isolated password reset. */
export function anonClient(storageKey?: string): SupabaseClient {
  return createClient(backendUrl(), backendKey(), {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      ...(storageKey ? { storageKey } : {}),
    },
  });
}
