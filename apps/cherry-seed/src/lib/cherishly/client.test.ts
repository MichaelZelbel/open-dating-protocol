import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_STORAGE_KEY } from "./client";

// The one-time code an email link brings (?token_hash=&type=) is exchanged for a session only on
// the pages the emails link to, and only after asking when someone is signed in here already: a
// link someone else made must not sign this browser into their account.
const auth = vi.hoisted(() => ({
  verifyOtp: vi.fn(() => Promise.resolve({ error: null as null | { message: string } })),
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth }) }));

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

const settled = (p: Promise<void>) =>
  Promise.race([p.then(() => true), new Promise((r) => setTimeout(() => r(false), 20))]);

beforeEach(() => {
  localStorage.clear();
  auth.verifyOtp.mockClear();
});
afterEach(() => window.history.replaceState(null, "", "/"));

describe("an email link's one-time code", () => {
  it("is used on the confirmation page when nobody is signed in", async () => {
    const client = await arrive("/auth/confirm?token_hash=abc&type=signup");
    expect(auth.verifyOtp).toHaveBeenCalledWith({ token_hash: "abc", type: "signup" });
    expect(client.arrivedVia()).toBe("signup");
    expect(await settled(client.emailLinkChecked())).toBe(true);
    expect(window.location.search).toBe("");
  });

  it("is used on the confirmation page that leads on, and on the reset page", async () => {
    await arrive("/auth/confirm/L3RvZ2V0aGVy?token_hash=abc&type=signup");
    expect(auth.verifyOtp).toHaveBeenCalledTimes(1);
    const reset = await arrive("/reset-password?token_hash=def&type=recovery");
    expect(auth.verifyOtp).toHaveBeenLastCalledWith({ token_hash: "def", type: "recovery" });
    expect(reset.arrivedVia()).toBe("recovery");
  });

  it("is dropped unused on any other page", async () => {
    for (const page of ["/", "/browse", "/account", "/auth/confirmed", "/telegram"]) {
      const client = await arrive(`${page}?token_hash=abc&type=signup&keep=1`);
      expect(client.arrivedVia()).toBeNull();
      expect(client.emailLinkHeld()).toBe(false);
      expect(window.location.pathname).toBe(page);
      expect(window.location.search).toBe("?keep=1");
    }
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("waits when someone is signed in here already, and is used once they say so", async () => {
    const client = await arrive("/auth/confirm?token_hash=abc&type=signup", true);
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(client.emailLinkHeld()).toBe(true);
    // the older session is not the link's, so the page must not take it for one
    expect(client.arrivedVia()).toBeNull();
    const checked = client.emailLinkChecked();
    expect(await settled(checked)).toBe(false);

    client.acceptEmailLink();
    expect(auth.verifyOtp).toHaveBeenCalledWith({ token_hash: "abc", type: "signup" });
    expect(client.emailLinkHeld()).toBe(false);
    expect(client.arrivedVia()).toBe("signup");
    expect(await settled(checked)).toBe(true);
  });

  it("is dropped unused when the signed-in person stays as they are", async () => {
    const client = await arrive("/reset-password?token_hash=def&type=recovery", true);
    const checked = client.emailLinkChecked();
    client.declineEmailLink();
    expect(await settled(checked)).toBe(true);
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(client.emailLinkHeld()).toBe(false);
    expect(client.arrivedVia()).toBeNull();
    expect(window.location.search).toBe("");
    client.acceptEmailLink();
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });
});
