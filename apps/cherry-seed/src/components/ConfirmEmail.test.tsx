// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  me: null as null | { name: string; household_id: string | null },
  navigate: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    search,
  }: {
    children: React.ReactNode;
    to: string;
    search?: Record<string, string>;
  }) => <a href={`${to}${search?.["next"] ? `?next=${search["next"]}` : ""}`}>{children}</a>,
  useNavigate: () => state.navigate,
}));
vi.mock("@/state/demo", () => ({ useDemo: () => ({ me: state.me, ready: true }) }));
// how this page load arrived, and the exchange of the link's one-time code for the session
const link = vi.hoisted(() => ({
  checked: Promise.resolve({
    type: "signup",
    accountId: "login-new",
  } as import("@/lib/cherishly/client").EmailLinkResult),
  // the link came while someone was signed in: it waits for their choice
  held: false,
  accept: vi.fn(),
  decline: vi.fn(),
}));
vi.mock("@/lib/cherishly/client", () => ({
  emailLinkChecked: () => link.checked,
  emailLinkHeld: () => link.held,
  acceptEmailLink: link.accept,
  declineEmailLink: link.decline,
}));
// the login this browser holds: undefined until read, null for nobody
const login = vi.hoisted(() => ({ id: "login-new" as string | null | undefined }));
vi.mock("@/lib/cherishly/use-login-id", () => ({ useLoginId: () => login.id }));

import { ConfirmEmail } from "./ConfirmEmail";

const KEEP = "/together/c/2a1b#2a1b&keep";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  link.checked = Promise.resolve({ type: "signup", accountId: "login-new" });
  link.held = false;
  link.accept.mockReset();
  link.decline.mockReset();
  login.id = "login-new";
  state.me = null;
  state.navigate.mockReset();
  window.history.replaceState(null, "", "/");
});

describe("the page a confirmation link lands on", () => {
  it("goes straight on to the page the sign-up began from, once this link signed the person in", async () => {
    state.me = { name: "Kira", household_id: null };
    render(<ConfirmEmail next={KEEP} />);
    expect(screen.getByText(/Taking you back/)).toBeVisible();
    await waitFor(() => expect(state.navigate).toHaveBeenCalledWith({ href: KEEP, replace: true }));
  });

  it("waits for the session before going on", async () => {
    render(<ConfirmEmail next={KEEP} />);
    await act(async () => {});
    expect(state.navigate).not.toHaveBeenCalled();
    expect(screen.getByText(/Confirming your email/)).toBeVisible();
  });

  it("does not take an unrelated signed-in account on to the next page", async () => {
    login.id = "login-old";
    state.me = { name: "Old", household_id: null };
    render(<ConfirmEmail next={KEEP} />);
    await act(async () => {});
    expect(state.navigate).not.toHaveBeenCalled();
  });

  it("waits for the link's own code to be checked: until then an older session may be the one signed in", async () => {
    link.checked = new Promise(() => {});
    state.me = { name: "Old", household_id: null };
    render(<ConfirmEmail next={KEEP} />);
    await act(async () => {});
    expect(state.navigate).not.toHaveBeenCalled();
    expect(screen.getByText(/Taking you back/)).toBeVisible();
  });

  it("does not go on when the page did not come by a confirmation link", async () => {
    vi.useFakeTimers();
    link.checked = Promise.resolve(null);
    state.me = { name: "Kira", household_id: null };
    render(<ConfirmEmail next={KEEP} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(state.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Your email is confirmed." })).toBeVisible();
  });

  it("never goes to another site", () => {
    state.me = { name: "Kira", household_id: null };
    render(<ConfirmEmail next="//evil.test/x" />);
    expect(state.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Your email is confirmed." })).toBeVisible();
  });

  it("offers the account and profile as before when there is no page to go on to", () => {
    state.me = { name: "Kira", household_id: null };
    render(<ConfirmEmail />);
    expect(state.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: /Create your profile/ })).toBeVisible();
  });

  it("keeps the page to go on to when the link is spent and they sign in instead", () => {
    window.history.replaceState(
      null,
      "",
      "/auth/confirm/x#error=access_denied&error_code=otp_expired",
    );
    render(<ConfirmEmail next={KEEP} />);
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe(
      `/signin?next=${KEEP}`,
    );
  });

  it("does not go on from a spent link, even with an older session signed in", async () => {
    window.history.replaceState(
      null,
      "",
      "/auth/confirm/x?error_description=Email+link+is+invalid+or+has+expired",
    );
    state.me = { name: "Old", household_id: null };
    render(<ConfirmEmail next={KEEP} />);
    await act(async () => {});
    expect(state.navigate).not.toHaveBeenCalled();
  });
});

describe("a confirmation link that comes while someone is signed in already", () => {
  it("asks before it signs this browser into the account in the link", async () => {
    link.held = true;
    link.checked = new Promise(() => {});
    login.id = "login-old";
    state.me = { name: "Old", household_id: null };
    render(<ConfirmEmail next={KEEP} />);
    expect(await screen.findByRole("heading", { name: "You are signed in as Old." })).toBeVisible();
    expect(link.accept).not.toHaveBeenCalled();
    expect(state.navigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Continue with this link" }));
    expect(link.accept).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Confirming your email/)).toBeVisible();
    expect(state.navigate).not.toHaveBeenCalled();
  });

  it("stays signed in as before when the person says so, and the link is not used", async () => {
    link.held = true;
    link.checked = Promise.resolve(null);
    login.id = "login-old";
    state.me = { name: "Old", household_id: null };
    render(<ConfirmEmail next={KEEP} />);
    fireEvent.click(await screen.findByRole("button", { name: "Stay signed in as Old" }));
    expect(link.decline).toHaveBeenCalledTimes(1);
    expect(link.accept).not.toHaveBeenCalled();
    expect(state.navigate).toHaveBeenCalledWith({ to: "/browse", replace: true });
    expect(state.navigate).not.toHaveBeenCalledWith({ href: KEEP, replace: true });
  });

  it("goes on at once when the stored login turned out to be gone", async () => {
    link.held = true;
    link.checked = Promise.resolve(null);
    login.id = null;
    render(<ConfirmEmail />);
    await waitFor(() => expect(link.accept).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: "Continue with this link" })).toBeNull();
  });
});
