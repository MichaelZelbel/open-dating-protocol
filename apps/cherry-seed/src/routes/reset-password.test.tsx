// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  setNewPassword: vi.fn(),
  breached: vi.fn(),
  navigate: vi.fn(),
  notify: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: Record<string, unknown>) => o,
  useNavigate: () => mocks.navigate,
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/lib/cherishly/api", () => ({ setNewPassword: mocks.setNewPassword }));
vi.mock("@/lib/cherishly/client", () => ({
  acceptEmailLink: vi.fn(),
  declineEmailLink: vi.fn(),
  emailLinkHeld: () => false,
  // the page was opened from a reset link
  arrivedVia: () => "recovery",
  db: () => ({
    auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
  }),
}));
vi.mock("@/state/demo", () => ({
  useDemo: () => ({ me: { email: "pat@b.co" }, ready: true, notify: mocks.notify }),
}));
vi.mock("@/lib/password", async (orig) => ({
  ...(await orig<typeof import("@/lib/password")>()),
  passwordBreached: (pw: string) => mocks.breached(pw),
}));

import { Route } from "./reset-password";

const Reset = (Route as unknown as { component: () => React.JSX.Element }).component;

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function set(pw: string, again = pw) {
  fireEvent.change(screen.getByLabelText("New password"), { target: { value: pw } });
  fireEvent.change(screen.getByLabelText("The same again"), { target: { value: again } });
  fireEvent.click(screen.getByRole("button", { name: "Save the new password" }));
}

describe("setting a new password", () => {
  it("has the same rule, bar and eye as signing up; the eye shows both fields", () => {
    render(<Reset />);
    expect(
      screen.getByText("At least 12 characters. A few words in a row work well."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect((screen.getByLabelText("New password") as HTMLInputElement).type).toBe("text");
    expect((screen.getByLabelText("The same again") as HTMLInputElement).type).toBe("text");
  });

  it("refuses 11 characters and a breached password, and saves a good one", async () => {
    mocks.breached.mockImplementation(async (pw: string) => pw === "password1234");
    mocks.setNewPassword.mockResolvedValue({ ok: true });
    render(<Reset />);
    set("eleven char");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The password needs at least 12 characters.",
    );
    set("password1234");
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(/leaked in data breaches/),
    );
    expect(mocks.setNewPassword).not.toHaveBeenCalled();
    set("kettle river purple");
    await waitFor(() => expect(mocks.setNewPassword).toHaveBeenCalledWith("kettle river purple"));
  });
});
