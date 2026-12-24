import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), signOut: vi.fn() }));
vi.mock("@/lib/cherishly/client", () => ({ db: () => ({ functions: { invoke: mocks.invoke } }) }));
vi.mock("@/lib/cherishly/api", () => ({ signOut: mocks.signOut }));

import { downloadManagedRecovery, signInAgain, SignInAgainFirst } from "./recovery";

/** What supabase-js gives back for an answer that is not 2xx: the Response is the error's context. */
const refusal = (status: number, body: unknown) => ({
  data: null,
  error: { context: new Response(JSON.stringify(body), { status }) },
});

beforeEach(() => vi.resetAllMocks());

describe("the account recovery file", () => {
  it("asks for a fresh sign-in when the server wants one", async () => {
    mocks.invoke.mockResolvedValue(
      refusal(403, {
        code: "recent_sign_in",
        error: "For your safety, please sign in again to download your keys.",
      }),
    );
    const failure = await downloadManagedRecovery().catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(SignInAgainFirst);
    expect((failure as Error).message).toBe(
      "For your safety, please sign in again to download your keys.",
    );
    expect(mocks.invoke).toHaveBeenCalledWith("odp-managed", { body: { operation: "export" } });
  });

  it("says plainly when the day's three downloads are used up", async () => {
    mocks.invoke.mockResolvedValue(
      refusal(429, {
        code: "export_limit",
        error: "You have downloaded your account recovery file three times today.",
      }),
    );
    const failure = await downloadManagedRecovery().catch((cause: unknown) => cause);
    expect(failure).not.toBeInstanceOf(SignInAgainFirst);
    expect((failure as Error).message).toBe(
      "You have downloaded your account recovery file three times today.",
    );
  });

  it("falls back to a general message for any other failure", async () => {
    mocks.invoke.mockResolvedValue(
      refusal(503, { error: "Your profile could not be prepared. Try again." }),
    );
    await expect(downloadManagedRecovery()).rejects.toThrow(
      "Your account recovery file could not be prepared. Try again.",
    );
  });

  it("signs out here and opens the sign-in page, which leads back to this page", async () => {
    window.history.replaceState(null, "", "/account?tab=home");
    mocks.signOut.mockResolvedValue({ ok: true });
    const go = vi.fn();
    await signInAgain(go);
    expect(mocks.signOut).toHaveBeenCalledOnce();
    expect(go).toHaveBeenCalledWith("/signin?next=%2Faccount%3Ftab%3Dhome&fresh=keys");
    expect(mocks.signOut.mock.invocationCallOrder[0]!).toBeLessThan(
      go.mock.invocationCallOrder[0]!,
    );
  });
});
