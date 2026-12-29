// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  signUp: vi.fn(),
  signInWithPassword: vi.fn(),
  resetPasswordForEmail: vi.fn(),
}));
vi.mock("@/lib/cherishly/client", () => ({
  db: () => ({
    auth: {
      signUp: mocks.signUp,
      signInWithPassword: mocks.signInWithPassword,
      resetPasswordForEmail: mocks.resetPasswordForEmail,
    },
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  createFileRoute: () => (o: unknown) => o,
}));

import { SignInForm, SignUpForm } from "./AccountForms";
import { CaptchaWidget, useCaptcha } from "./Captcha";
import { requestPasswordReset, signIn, signUp } from "@/lib/cherishly/api";

const TEST_KEY = "1x00000000000000000000AA";
let render_ = vi.fn();
let reset = vi.fn();

function setKey(key: string) {
  (window as unknown as { __APP_SETTINGS__: unknown }).__APP_SETTINGS__ = {
    name: "Cherishly",
    mailFrom: "",
    turnstileSiteKey: key,
    signInProviders: [],
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  render_ = vi.fn();
  reset = vi.fn();
  (window as unknown as { turnstile: unknown }).turnstile = {
    render: (_el: unknown, o: { callback: (t: string) => void }) => {
      render_(o);
      o.callback("tok-1");
      return "w1";
    },
    reset,
    remove: vi.fn(),
  };
  for (const m of Object.values(mocks)) m.mockResolvedValue({ data: {}, error: null });
});
afterEach(() => {
  cleanup();
  delete (window as unknown as { turnstile?: unknown }).turnstile;
  delete (window as unknown as { __APP_SETTINGS__?: unknown }).__APP_SETTINGS__;
});

describe("the robot check", () => {
  it("renders the widget on sign-in and sends the token, then resets", async () => {
    setKey(TEST_KEY);
    render(<SignInForm onDone={() => {}} startWithCode={false} />);
    await waitFor(() => expect(render_).toHaveBeenCalled());
    expect(render_.mock.calls[0]?.[0]).toMatchObject({ sitekey: TEST_KEY, size: "flexible" });
    fireEvent.change(document.querySelector("input[type=email]")!, { target: { value: "a@b.co" } });
    fireEvent.change(document.querySelector("input[type=password]")!, { target: { value: "pw" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(mocks.signInWithPassword).toHaveBeenCalled());
    expect(mocks.signInWithPassword.mock.calls[0]?.[0]).toMatchObject({
      options: { captchaToken: "tok-1" },
    });
    await waitFor(() => expect(reset).toHaveBeenCalledWith("w1"));
  });

  it("sets an action on the widget only when the form asks for one", async () => {
    setKey(TEST_KEY);
    render(<SignInForm onDone={() => {}} />);
    await waitFor(() => expect(render_).toHaveBeenCalled());
    expect(render_.mock.calls[0]?.[0]).not.toHaveProperty("action");
    cleanup();
    render_.mockClear();
    function Form() {
      const captcha = useCaptcha();
      return <CaptchaWidget captcha={captcha} action="waitlist" />;
    }
    render(<Form />);
    await waitFor(() => expect(render_).toHaveBeenCalled());
    expect(render_.mock.calls[0]?.[0]).toMatchObject({ sitekey: TEST_KEY, action: "waitlist" });
  });

  it("offers to load the check again when it was blocked, on the form itself", async () => {
    setKey(TEST_KEY);
    const working = window.turnstile;
    delete (window as unknown as { turnstile?: unknown }).turnstile;
    const scripts = () => document.querySelectorAll<HTMLScriptElement>("script[src*=cloudflare]");
    render(<SignInForm onDone={() => {}} startWithCode={false} />);
    expect(scripts()).toHaveLength(1);
    // an ad blocker stops the file
    fireEvent.error(scripts()[0]!);
    expect(await screen.findByText(/An ad blocker may be stopping it\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
    // blocked again, this time with an empty file that loads and brings nothing
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("button", { name: "Trying again…" })).toBeDisabled();
    expect(scripts()).toHaveLength(1);
    fireEvent.load(scripts()[0]!);
    // the blocker is off now
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    (window as unknown as { turnstile: unknown }).turnstile = working;
    fireEvent.load(scripts()[0]!);
    await waitFor(() => expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled());
    expect(screen.queryByText(/An ad blocker/)).toBeNull();
    await waitFor(() => expect(screen.queryByRole("button", { name: /Try/ })).toBeNull());
    scripts().forEach((s) => s.remove());
  });

  it("renders the widget on sign-up", async () => {
    setKey(TEST_KEY);
    render(<SignUpForm submitLabel="Join" />);
    await waitFor(() => expect(render_).toHaveBeenCalled());
  });

  it("passes the token on every auth call", async () => {
    await signUp(
      { email: "a@b.co", password: "12345678", name: "A", birth_date: "1996-03-14", consent: true },
      undefined,
      undefined,
      "t",
    );
    expect(mocks.signUp.mock.calls[0]?.[0].options.captchaToken).toBe("t");
    await signIn("a@b.co", "pw", "t");
    expect(mocks.signInWithPassword.mock.calls[0]?.[0].options.captchaToken).toBe("t");
    await requestPasswordReset("a@b.co", "t");
    expect(mocks.resetPasswordForEmail.mock.calls[0]?.[1].captchaToken).toBe("t");
  });

  it("with no key: no widget, no script, no token", async () => {
    setKey("");
    render(<SignInForm onDone={() => {}} startWithCode={false} />);
    expect(render_).not.toHaveBeenCalled();
    expect(document.querySelector("script[src*=cloudflare]")).toBeNull();
    fireEvent.change(document.querySelector("input[type=email]")!, { target: { value: "a@b.co" } });
    fireEvent.change(document.querySelector("input[type=password]")!, { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(mocks.signInWithPassword).toHaveBeenCalled());
    expect(mocks.signInWithPassword.mock.calls[0]?.[0]).not.toHaveProperty("options");
    await signUp({
      email: "a@b.co",
      password: "12345678",
      name: "A",
      birth_date: "1996-03-14",
      consent: true,
    });
    expect(mocks.signUp.mock.calls[0]?.[0].options).not.toHaveProperty("captchaToken");
  });
});
