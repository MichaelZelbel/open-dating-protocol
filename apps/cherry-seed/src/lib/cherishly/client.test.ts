import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_STORAGE_KEY } from "./client";

// The one-time code an email link brings (?token_hash=&type=) is exchanged for a session only on
// the pages the emails link to, and only after asking when someone is signed in here already: a
// link someone else made must not sign this browser into their account.
const auth = vi.hoisted(() => ({
  verifyOtp: vi.fn(),
  exchangeCodeForSession: vi.fn(),
}));
const createClient = vi.hoisted(() => vi.fn(() => ({ auth })));
vi.mock("@supabase/supabase-js", () => ({ createClient }));

type Client = typeof import("./client");

// the client keeps what the address brought for the life of the page, so each test loads it anew
async function arrive(address: string, signedIn = false): Promise<Client> {
  window.history.replaceState(null, "", address);
  if (signedIn)
    localStorage.setItem(
      AUTH_STORAGE_KEY,
      JSON.stringify({ access_token: "a", refresh_token: "r", user: { id: "login-old" } }),
    );
  vi.resetModules();
  const client = await import("./client");
  client.db();
  return client;
}

const settled = (p: Promise<unknown>) =>
  Promise.race([p.then(() => true), new Promise((r) => setTimeout(() => r(false), 20))]);

beforeEach(() => {
  localStorage.clear();
  createClient.mockClear();
  auth.verifyOtp.mockReset().mockResolvedValue({
    data: { session: { user: { id: "confirmed-login" } } },
    error: null,
  });
  auth.exchangeCodeForSession.mockReset().mockResolvedValue({ data: { session: {} }, error: null });
});
afterEach(() => window.history.replaceState(null, "", "/"));

describe("an email link's one-time code", () => {
  it("is used on the confirmation page when nobody is signed in", async () => {
    const client = await arrive("/auth/confirm?token_hash=abc&type=signup");
    expect(auth.verifyOtp).toHaveBeenCalledWith({ token_hash: "abc", type: "signup" });
    expect(await client.emailLinkChecked()).toEqual({
      type: "signup",
      accountId: "confirmed-login",
    });
    expect(window.location.search).toBe("");
  });

  it("is used on the confirmation page that leads on, and on the reset page", async () => {
    await arrive("/auth/confirm/L3RvZ2V0aGVy?token_hash=abc&type=signup");
    expect(auth.verifyOtp).toHaveBeenCalledTimes(1);
    const reset = await arrive("/reset-password?token_hash=def&type=recovery");
    expect(auth.verifyOtp).toHaveBeenLastCalledWith({ token_hash: "def", type: "recovery" });
    expect(await reset.emailLinkChecked()).toEqual({
      type: "recovery",
      accountId: "confirmed-login",
    });
  });

  it("is dropped unused on any other page", async () => {
    for (const page of ["/", "/browse", "/account", "/auth/confirmed", "/telegram"]) {
      const client = await arrive(`${page}?token_hash=abc&type=signup&keep=1`);
      expect(await client.emailLinkChecked()).toBeNull();
      expect(client.emailLinkHeld()).toBe(false);
      expect(window.location.pathname).toBe(page);
      expect(window.location.search).toBe("?keep=1");
    }
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("takes only the email link type that belongs on each page", async () => {
    const reset = await arrive("/reset-password?token_hash=abc&type=signup");
    expect(await reset.emailLinkChecked()).toBe("failed");
    const confirm = await arrive("/auth/confirm?token_hash=def&type=recovery");
    expect(await confirm.emailLinkChecked()).toBe("failed");
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("reports success only when Supabase returns a verified session", async () => {
    auth.verifyOtp.mockResolvedValueOnce({
      data: { session: null },
      error: { message: "Expired" },
    });
    const client = await arrive("/reset-password?token_hash=abc&type=recovery");
    expect(await client.emailLinkChecked()).toBe("failed");
    expect(window.location.search).toBe("");
  });

  it("waits when someone is signed in here already, and is used once they say so", async () => {
    const client = await arrive("/auth/confirm?token_hash=abc&type=signup", true);
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(client.emailLinkHeld()).toBe(true);
    expect(window.location.search).toBe("");
    const checked = client.emailLinkChecked();
    expect(await settled(checked)).toBe(false);

    client.acceptEmailLink();
    expect(auth.verifyOtp).toHaveBeenCalledWith({ token_hash: "abc", type: "signup" });
    expect(client.emailLinkHeld()).toBe(false);
    expect(await checked).toEqual({ type: "signup", accountId: "confirmed-login" });
  });

  it("is dropped unused when the signed-in person stays as they are", async () => {
    const client = await arrive("/reset-password?token_hash=def&type=recovery", true);
    const checked = client.emailLinkChecked();
    client.declineEmailLink();
    expect(await checked).toBeNull();
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(client.emailLinkHeld()).toBe(false);
    expect(window.location.search).toBe("");
    client.acceptEmailLink();
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });
});

describe("a provider uses the browser's code verifier", () => {
  it("configures the SDK for PKCE and handles the code on the sign-in page", async () => {
    const client = await arrive("/signin?next=%2Flikes&code=provider-return");
    expect(createClient).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.objectContaining({
        auth: expect.objectContaining({ detectSessionInUrl: false, flowType: "pkce" }),
      }),
    );
    expect(auth.exchangeCodeForSession).toHaveBeenCalledWith("provider-return");
    expect(await client.providerLinkChecked()).toBe(true);
    expect(window.location.search).toBe("?next=%2Flikes");
    client.providerLinkHandled();
    expect(client.providerLinkChecked()).toBeNull();
  });

  it("leaves another page's code and fragment for that page", async () => {
    const client = await arrive("/browse?code=another-feature#details");
    expect(client.providerLinkChecked()).toBeNull();
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(window.location.search).toBe("?code=another-feature");
    expect(window.location.hash).toBe("#details");
  });
});
