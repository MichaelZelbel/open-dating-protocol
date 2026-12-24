// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  finishSignUp: vi.fn(),
  reload: vi.fn(),
  navigate: vi.fn(),
  next: "/likes",
  me: { name: "Pat", email: "pat@b.co", finished: false } as Record<string, unknown>,
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: Record<string, unknown>) => ({
    ...o,
    useSearch: () => ({ next: mocks.next }),
  }),
  useNavigate: () => mocks.navigate,
}));
vi.mock("@/lib/cherishly/api", () => ({ finishSignUp: mocks.finishSignUp, signOut: vi.fn() }));
vi.mock("@/state/demo", () => ({
  useDemo: () => ({ me: mocks.me, reload: mocks.reload }),
  useRequireSignIn: () => true,
}));

import { Route } from "./welcome";

const Welcome = (Route as unknown as { component: () => React.JSX.Element }).component;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.me["finished"] = false;
  mocks.next = "/likes";
});

function fill(year: string, consent: boolean) {
  fireEvent.change(screen.getByLabelText("Day"), { target: { value: "14" } });
  fireEvent.change(screen.getByLabelText("Month"), { target: { value: "3" } });
  fireEvent.change(screen.getByLabelText("Year"), { target: { value: year } });
  if (consent) fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
}

describe("the finish step", () => {
  it("says what fits everybody: continuing accepts the terms, not creating an account", () => {
    render(<Welcome />);
    expect(screen.getByText(/By continuing you accept the/)).toBeTruthy();
    expect(screen.queryByText(/By creating an account/)).toBeNull();
    expect(screen.getByText(/Tell us a little, and your profile can begin\./)).toBeTruthy();
  });

  it("for somebody bringing an account, says why the name and the date of birth are asked", () => {
    mocks.next = "/open-dating";
    render(<Welcome />);
    expect(screen.queryByText(/your profile can begin/)).toBeNull();
    expect(
      screen.getByText(
        /We ask for your first name and your date of birth because only adults may use Cherishly, and we need to know what to call you\./,
      ),
    ).toBeTruthy();
  });

  it("prefills only the first name of a provider's full name", () => {
    mocks.me["name"] = "Pat Example Jones";
    render(<Welcome />);
    expect((screen.getByLabelText(/name/i) as HTMLInputElement).value).toBe("Pat");
    mocks.me["name"] = "Pat";
  });

  it("refuses under 18 before anything is sent, and does not ask again in this browser", async () => {
    const view = render(<Welcome />);
    fill(String(new Date().getFullYear() - 17), true);
    expect((await screen.findByRole("status")).textContent).toMatch(
      /^Sorry, Cherishly is only for adults\./,
    );
    expect(mocks.finishSignUp).not.toHaveBeenCalled();
    view.unmount();
    render(<Welcome />);
    expect((await screen.findByRole("status")).textContent).toMatch(/only for adults/);
    expect(screen.queryByLabelText("Day")).toBeNull();
    localStorage.clear();
  });

  it("refuses without the consent tick", async () => {
    render(<Welcome />);
    fill("1996", false);
    expect((await screen.findByRole("alert")).textContent).toMatch(/agreement/);
    expect(mocks.finishSignUp).not.toHaveBeenCalled();
  });

  it("sends the prefilled name, date of birth and consent, reloads, and goes on to next once finished", async () => {
    mocks.finishSignUp.mockResolvedValue({ ok: true });
    const view = render(<Welcome />);
    fill("1996", true);
    await waitFor(() => expect(mocks.reload).toHaveBeenCalled());
    expect(mocks.finishSignUp).toHaveBeenCalledWith({
      name: "Pat",
      birth_date: "1996-03-14",
      consent: true,
    });
    mocks.me["finished"] = true;
    view.rerender(<Welcome />);
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({ href: "/likes", replace: true }),
    );
  });

  it("goes on to a Together Test result with its request to keep, fragment and all", async () => {
    mocks.next = "/together/c/2abc#2abcd&keep=2abcde&roles=leader";
    mocks.me["finished"] = true;
    render(<Welcome />);
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({ href: mocks.next, replace: true }),
    );
  });
});
