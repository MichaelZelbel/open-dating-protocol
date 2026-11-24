// The app's own Supabase project (Cherishly, eu-central-1): sign-up, sign-in and all user data.
// Not the Lovable Cloud project in src/integrations/supabase, which this app no longer uses.
//
// The URL and the publishable key are public by design: every browser gets them. What a request
// may do is decided in the database (row level security and the functions in db/migrations), never
// by keeping these secret. The secret key is never used by the app.
import { createClient, type EmailOtpType, type SupabaseClient } from "@supabase/supabase-js";

import { settings } from "@/config/settings";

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
let verifying = false;

/**
 * How this page load arrived, read from the address before the client takes the session out of it:
 * "recovery" after a password-reset link, "signup" after a confirmation link, otherwise null.
 */
export function arrivedVia(): string | null {
  if (typeof window !== "undefined" && !browserClient) db();
  return arrival;
}

/** The browser's client, signed in as the person (session in local storage). */
export function db(): SupabaseClient {
  if (typeof window === "undefined") return anonClient();
  if (!browserClient) {
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    arrival = hash.get("access_token") ? hash.get("type") : null;
    // Emails link to our own address with a one-time code (Gmail dropped mails that linked to the
    // Supabase verify address); the code is exchanged for the session here.
    const q = new URLSearchParams(window.location.search);
    if (q.get("token_hash") && q.get("type")) arrival = q.get("type");
  }
  browserClient ??= createClient(backendUrl(), backendKey(), {
    auth: {
      storageKey: AUTH_STORAGE_KEY,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      // the confirmation and reset links work on any device, not only in the browser that asked
      flowType: "implicit",
    },
  });
  if (!verifying && typeof window !== "undefined") {
    const q = new URLSearchParams(window.location.search);
    const token_hash = q.get("token_hash");
    const type = q.get("type");
    if (token_hash && type) {
      verifying = true;
      const done = (message: string | null) => {
        const url = new URL(window.location.href);
        url.searchParams.delete("token_hash");
        url.searchParams.delete("type");
        if (message === null) return window.history.replaceState(null, "", url.toString());
        // reload so the page reads the error from the address like any other failed link
        url.searchParams.set("error_description", message);
        window.location.replace(url.toString());
      };
      browserClient.auth
        .verifyOtp({ token_hash, type: type as EmailOtpType })
        .then(({ error }) => done(error ? error.message : null))
        .catch(() => done("Link could not be checked"));
    }
  }
  return browserClient;
}

/** A client without a session: the server (the MCP door) and server rendering. */
export function anonClient(): SupabaseClient {
  return createClient(backendUrl(), backendKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
