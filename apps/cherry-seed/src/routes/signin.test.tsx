// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const search = vi.hoisted(() => ({ value: { next: "/likes" } as Record<string, string> }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: Record<string, unknown>) => ({
    ...o,
    useSearch: () => search.value,
  }),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  useNavigate: () => vi.fn(),
}));
vi.mock("@/state/demo", () => ({
  useDemo: () => ({ me: null, ready: true, reload: vi.fn(), notify: vi.fn() }),
}));
vi.mock("@/components/AccountForms", () => ({
  ProviderButtons: () => <div data-testid="buttons">buttons</div>,
  SignInForm: () => <div data-testid="form">sign-in form</div>,
  SignUpForm: () => <div data-testid="form">sign-up form</div>,
}));

import { Route } from "./signin";

const SignIn = (Route as unknown as { component: () => React.JSX.Element }).component;

afterEach(() => {
  cleanup();
  search.value = { next: "/likes" };
  window.history.replaceState(null, "", "/");
});

describe("coming back from a provider", () => {
  it("shows one sentence for an error in the address, and cleans the address", () => {
    window.history.replaceState(
      null,
      "",
      "/signin?next=%2Flikes#error=access_denied&error_description=User+said+no",
    );
    render(<SignIn />);
    expect(screen.getByRole("alert").textContent).toBe(
      "That sign-in did not finish, so nothing was changed. Try again, or use your email.",
    );
    expect(window.location.hash).toBe("");
    expect(window.location.search).toBe("?next=%2Flikes");
  });

  it("shows nothing when there is no error", () => {
    render(<SignIn />);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("provider buttons", () => {
  it.each([
    ["sign in", { next: "/likes" }, "sign-in form"],
    ["create account", { next: "/likes", mode: "signup" }, "sign-up form"],
  ])("sit above the form on the %s tab", (_name, value, formText) => {
    search.value = value;
    render(<SignIn />);
    const buttons = screen.getByTestId("buttons");
    const form = screen.getByTestId("form");
    expect(form.textContent).toBe(formText);
    expect(buttons.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
