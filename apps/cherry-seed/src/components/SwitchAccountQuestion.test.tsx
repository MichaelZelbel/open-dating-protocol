import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SwitchAccountQuestion } from "./SwitchAccountQuestion";

const mocks = vi.hoisted(() => ({
  login: "login-pat" as string | null | undefined,
  me: { name: "Pat", email: "pat@example.com" } as null | { name: string; email: string | null },
}));
vi.mock("@/lib/cherishly/use-login-id", () => ({ useLoginId: () => mocks.login }));
vi.mock("@/state/demo", () => ({ useDemo: () => ({ me: mocks.me }) }));

beforeEach(() => {
  mocks.login = "login-pat";
  mocks.me = { name: "Pat", email: "pat@example.com" };
});

describe("the question before a link replaces the account signed in here", () => {
  it("warns on a confirmation link, which someone may have sent on purpose", () => {
    render(<SwitchAccountQuestion link="confirm" onContinue={vi.fn()} onStay={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "You are signed in as Pat." })).toBeVisible();
    expect(screen.getByText(/If someone sent it to you, it may be theirs/)).toBeVisible();
  });

  it("names a password reset plainly, without the warning", () => {
    render(<SwitchAccountQuestion link="reset" onContinue={vi.fn()} onStay={vi.fn()} />);
    expect(
      screen.getByText(
        "This link sets a new password for the account it was sent to. Continue with it?",
      ),
    ).toBeVisible();
    expect(screen.queryByText(/may be theirs/)).toBeNull();
  });

  it("names the bot's link plainly, without the warning", () => {
    render(<SwitchAccountQuestion link="telegram" onContinue={vi.fn()} onStay={vi.fn()} />);
    expect(screen.getByText(/the Telegram account that asked the bot for it/)).toBeVisible();
    expect(screen.queryByText(/may be theirs/)).toBeNull();
  });

  it("continues or stays by the person's choice", () => {
    const onContinue = vi.fn();
    const onStay = vi.fn();
    const { unmount } = render(
      <SwitchAccountQuestion link="reset" onContinue={onContinue} onStay={onStay} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in as Pat" }));
    expect(onStay).toHaveBeenCalledTimes(1);
    expect(onContinue).not.toHaveBeenCalled();
    unmount();
    render(<SwitchAccountQuestion link="reset" onContinue={onContinue} onStay={onStay} />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with this link" }));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it("asks nobody who is not signed in: the link goes on at once", () => {
    mocks.login = null;
    mocks.me = null;
    const onContinue = vi.fn();
    render(<SwitchAccountQuestion link="confirm" onContinue={onContinue} onStay={vi.fn()} />);
    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Continue with this link" })).toBeNull();
  });
});
