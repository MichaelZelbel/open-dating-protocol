import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const ask = vi.fn();
vi.mock("@/lib/cherishly/api", () => ({ requestPasswordReset: (...a: unknown[]) => ask(...a) }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: unknown) => o,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
// the robot check has its own tests
vi.mock("@/components/Captcha", () => ({
  useCaptcha: () => ({ token: undefined, waiting: false, reset: () => {} }),
  CaptchaWidget: () => null,
}));
import { Forgot } from "./forgot-password";

describe("asking for a new password", () => {
  it("leads back to a mistyped address", async () => {
    ask.mockResolvedValue({ ok: true });
    render(<Forgot />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "pat@exmaple.com" } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /link/ })));
    expect(screen.getByRole("heading", { name: "Check your inbox" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change it" }));
    expect(screen.getByLabelText<HTMLInputElement>("Email").value).toBe("pat@exmaple.com");
  });
});
