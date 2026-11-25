// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  signInWithOtp: vi.fn(),
  verifyOtp: vi.fn(),
  signInWithOAuth: vi.fn(),
}));
vi.mock("@/lib/cherishly/client", () => ({
  db: () => ({
    auth: {
      signInWithOtp: mocks.signInWithOtp,
      verifyOtp: mocks.verifyOtp,
      signInWithOAuth: mocks.signInWithOAuth,
    },
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

import { ProviderButtons, SignInWithCode } from "./AccountForms";

beforeEach(() => {
  (window as unknown as { __APP_SETTINGS__: unknown }).__APP_SETTINGS__ = {
    name: "Cherishly",
    mailFrom: "",
    turnstileSiteKey: "",
    signInProviders: ["discord", "google"],
  };
  vi.useFakeTimers();
  mocks.signInWithOtp.mockResolvedValue({ error: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

const click = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};

async function askForCode(email = "pat@example.com") {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
  await click("Email me a code");
}

describe("the code form", () => {
  it("names a bad address before sending anything", async () => {
    render(<SignInWithCode onDone={vi.fn()} />);
    await askForCode("nope");
    expect(screen.getByRole("alert").textContent).toBe("Enter your email address.");
    expect(mocks.signInWithOtp).not.toHaveBeenCalled();
  });

  it("signs in with the code, spaces and all, and then calls onDone", async () => {
    mocks.verifyOtp.mockResolvedValue({ error: null });
    const onDone = vi.fn();
    render(<SignInWithCode onDone={onDone} />);
    await askForCode();
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "123 456" } });
    await click("Sign in");
    expect(mocks.verifyOtp).toHaveBeenCalledWith({
      email: "pat@example.com",
      token: "123456",
      type: "email",
    });
    expect(onDone).toHaveBeenCalled();
  });

  it("shows one sentence for a wrong code and keeps the form", async () => {
    mocks.verifyOtp.mockResolvedValue({
      error: { status: 403, code: "otp_expired", message: "x" },
    });
    const onDone = vi.fn();
    render(<SignInWithCode onDone={onDone} />);
    await askForCode();
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "000000" } });
    await click("Sign in");
    expect(screen.getByRole("alert").textContent).toBe("That code is wrong or has expired.");
    expect(onDone).not.toHaveBeenCalled();
  });

  it("allows a new code only after 60 seconds", async () => {
    render(<SignInWithCode onDone={vi.fn()} />);
    await askForCode();
    const resend = () =>
      screen.getByRole("button", { name: /Send a new code/ }) as HTMLButtonElement;
    expect(resend().disabled).toBe(true);
    expect(resend().textContent).toBe("Send a new code in 60 s");
    const seconds = async (n: number) => {
      for (let i = 0; i < n; i++)
        await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    };
    await seconds(59);
    expect(resend().disabled).toBe(true);
    await seconds(1);
    expect(resend().disabled).toBe(false);
    await click("Send a new code");
    expect(mocks.signInWithOtp).toHaveBeenCalledTimes(2);
    expect(resend().disabled).toBe(true);
  });
});

describe("provider buttons", () => {
  it("follow the setting's order, and nothing shows when it is empty", () => {
    const view = render(<ProviderButtons next="/likes" />);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Continue with Discord",
      "Continue with Google",
    ]);
    cleanup();
    (
      window as unknown as { __APP_SETTINGS__: { signInProviders: string[] } }
    ).__APP_SETTINGS__.signInProviders = [];
    view.unmount();
    const empty = render(<ProviderButtons next="/likes" />);
    expect(empty.container.textContent).toBe("");
  });

  it("starts the provider with a return to /signin on this origin", async () => {
    mocks.signInWithOAuth.mockResolvedValue({ error: null });
    render(<ProviderButtons next="/likes?a=1" />);
    fireEvent.click(screen.getByRole("button", { name: /Google/ }));
    await vi.waitFor(() => expect(mocks.signInWithOAuth).toHaveBeenCalled());
    expect(mocks.signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: { redirectTo: `${window.location.origin}/signin?next=%2Flikes%3Fa%3D1` },
    });
  });

  it("says one sentence when the provider cannot be reached", async () => {
    mocks.signInWithOAuth.mockResolvedValue({ error: { message: "boom" } });
    render(<ProviderButtons next="/browse" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Discord/ }));
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "We could not reach Discord just now. Try again, or use your email.",
    );
  });
});
