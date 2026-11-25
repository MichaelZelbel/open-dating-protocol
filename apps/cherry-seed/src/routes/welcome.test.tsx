// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  finishSignUp: vi.fn(),
  reload: vi.fn(),
  navigate: vi.fn(),
  me: { name: "Pat", email: "pat@b.co", finished: false } as Record<string, unknown>,
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: Record<string, unknown>) => ({
    ...o,
    useSearch: () => ({ next: "/likes" }),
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
});

function fill(age: string, consent: boolean) {
  fireEvent.change(screen.getByLabelText(/Your age/), { target: { value: age } });
  if (consent) fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
}

describe("the finish step", () => {
  it("prefills only the first name of a provider's full name", () => {
    mocks.me["name"] = "Pat Example Jones";
    render(<Welcome />);
    expect((screen.getByLabelText(/name/i) as HTMLInputElement).value).toBe("Pat");
    mocks.me["name"] = "Pat";
  });

  it("refuses under 18 before anything is sent", async () => {
    render(<Welcome />);
    fill("17", true);
    expect((await screen.findByRole("alert")).textContent).toMatch(/18 or older/);
    expect(mocks.finishSignUp).not.toHaveBeenCalled();
  });

  it("refuses without the consent tick", async () => {
    render(<Welcome />);
    fill("30", false);
    expect((await screen.findByRole("alert")).textContent).toMatch(/agreement/);
    expect(mocks.finishSignUp).not.toHaveBeenCalled();
  });

  it("sends the prefilled name, age and consent, reloads, and goes on to next once finished", async () => {
    mocks.finishSignUp.mockResolvedValue({ ok: true });
    const view = render(<Welcome />);
    fill("30", true);
    await waitFor(() => expect(mocks.reload).toHaveBeenCalled());
    expect(mocks.finishSignUp).toHaveBeenCalledWith({ name: "Pat", age: 30, consent: true });
    mocks.me["finished"] = true;
    view.rerender(<Welcome />);
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({ href: "/likes", replace: true }),
    );
  });
});
