import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const inviteInfo = vi.fn();
vi.mock("@/lib/cherishly/api", () => ({
  inviteInfo: (token: string) => inviteInfo(token),
  acceptInvite: vi.fn(),
  clearPendingInvite: vi.fn(),
  pendingInvite: vi.fn(),
}));
vi.mock("@/config/settings", () => ({ appName: () => "Cherishly" }));
vi.mock("@/components/AccountForms", () => ({ SignUpForm: () => <p>THE FORM</p> }));
const app = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("@/state/demo", () => ({ useDemo: () => app.current }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: object) => ({ ...o, useParams: () => ({ token: "t1" }) }),
  useNavigate: () => () => {},
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
import { Route } from "./join.$token";

const Join = (Route as unknown as { component: () => ReactNode }).component;
const info = {
  name: "Alex",
  invited_by: "Sam",
  household: "Sam and Alex",
  people: ["Sam", "Alex"],
};

describe("an invite to join a profile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    app.current = { me: null, ready: true, error: null, reload: vi.fn(() => Promise.resolve()) };
  });

  it("is not called broken when only the connection was lost, and is read again", async () => {
    inviteInfo.mockResolvedValueOnce({ ok: false, code: "network", error: "No connection." });
    render(<Join />);
    expect(await screen.findByRole("heading", { name: "Could not reach Cherishly." })).toBeTruthy();
    expect(screen.queryByText(/does not open anything/)).toBeNull();
    inviteInfo.mockResolvedValueOnce({ ok: true, info });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("THE FORM")).toBeTruthy();
  });

  it("does not wait for the rest of the app when there is no connection at all", async () => {
    app.current = { ...app.current, ready: false };
    inviteInfo.mockResolvedValue({ ok: false, code: "network", error: "No connection." });
    render(<Join />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByRole("button", { name: "Try again" });
    expect(inviteInfo).toHaveBeenCalledTimes(2);
    expect(app.current["reload"]).toHaveBeenCalledTimes(1);
  });

  it("ends the wait when the invite was read but the app was not", async () => {
    app.current = { ...app.current, ready: false, error: "Cherishly could not load right now." };
    inviteInfo.mockResolvedValue({ ok: true, info });
    render(<Join />);
    expect(await screen.findByRole("heading", { name: "Could not reach Cherishly." })).toBeTruthy();
    expect(screen.queryByText(/Reading the invite/)).toBeNull();
  });

  it("says so when the invite really does not open anything", async () => {
    inviteInfo.mockResolvedValueOnce({ ok: false, code: "not_found", error: "It was used." });
    render(<Join />);
    expect(
      await screen.findByRole("heading", { name: "This invite does not open anything." }),
    ).toBeTruthy();
  });
});
