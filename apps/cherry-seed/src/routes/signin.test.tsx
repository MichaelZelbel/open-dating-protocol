// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const search = vi.hoisted(() => ({ value: { next: "/likes" } as Record<string, string> }));
const formProps = vi.hoisted(() => ({ value: null as Record<string, unknown> | null }));
const providerLinkChecked = vi.hoisted(() => vi.fn((): Promise<boolean> | null => null));
const providerLinkHandled = vi.hoisted(() => vi.fn());
vi.mock("@/lib/cherishly/client", () => ({ providerLinkChecked, providerLinkHandled }));
// The open app makes logins here; a build whose join page replaces making a profile sends new people there.
const registry = vi.hoisted(() => ({
  replacement: undefined as undefined | { to: string; label: string },
}));
vi.mock("@/extensions/registry", async (original) => ({
  ...(await original<object>()),
  createProfileReplacement: () => registry.replacement,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: Record<string, unknown>) => ({
    ...o,
    useSearch: () => search.value,
  }),
  Link: ({
    children,
    to,
    search,
  }: {
    children: React.ReactNode;
    to?: string;
    search?: Record<string, string>;
  }) => <a href={`${to}?${new URLSearchParams(search)}`}>{children}</a>,
  useNavigate: () => vi.fn(),
}));
const demo = vi.hoisted(() => ({
  person: null as { household_id: string | null } | null,
  notify: vi.fn(),
}));
vi.mock("@/state/demo", () => ({
  useDemo: () => ({ me: null, ready: true, reload: async () => demo.person, notify: demo.notify }),
}));
vi.mock("@/components/AccountForms", () => ({
  ProviderButtons: () => <div data-testid="buttons">buttons</div>,
  SignInForm: (p: Record<string, unknown>) => {
    formProps.value = p;
    return <div data-testid="form">sign-in form</div>;
  },
  SignUpForm: (p: Record<string, unknown>) => {
    formProps.value = p;
    return <div data-testid="form">sign-up form</div>;
  },
}));

import { Route } from "./signin";

const SignIn = (Route as unknown as { component: () => React.JSX.Element }).component;

afterEach(() => {
  cleanup();
  demo.notify.mockClear();
  providerLinkChecked.mockClear();
  providerLinkHandled.mockClear();
  registry.replacement = undefined;
  formProps.value = null;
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

  it("offers another way in when the provider could not verify the return", async () => {
    providerLinkChecked.mockReturnValueOnce(Promise.resolve(false));
    render(<SignIn />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/did not finish/));
    expect(providerLinkHandled).toHaveBeenCalledOnce();
  });
});

describe("before you start", () => {
  it("links to the fictional profiles where it says that one can browse them", () => {
    render(<SignIn />);
    const link = screen.getByRole("link", { name: "browse fictional sample profiles" });
    expect(link.getAttribute("href")).toMatch(/^\/browse/);
    expect(link.closest("li")?.textContent).toBe(
      "You can browse fictional sample profiles before signing in.",
    );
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

describe("the notice after signing in", () => {
  const signIn = async () => {
    render(<SignIn />);
    await (formProps.value?.["onDone"] as () => Promise<void>)();
  };
  it("says Welcome back only to somebody who has a profile here", async () => {
    demo.person = { household_id: "hh_1" };
    await signIn();
    expect(demo.notify).toHaveBeenCalledWith("Welcome back.");
  });
  it("tells somebody new that they are signed in", async () => {
    demo.person = { household_id: null };
    await signIn();
    expect(demo.notify).toHaveBeenCalledWith("You are signed in.");
  });
});

describe("somebody bringing a dating account", () => {
  it("reads the first step until the code was sent, then no more", () => {
    search.value = { next: "/open-dating" };
    const { rerender } = render(<SignIn />);
    const note =
      "Sign in with your email first. After that you choose where your dating account is.";
    expect(screen.getByText(note)).toBeTruthy();
    act(() => (formProps.value?.["onCodeSent"] as () => void)());
    rerender(<SignIn />);
    expect(screen.queryByText(note)).toBeNull();
  });
});

describe("the sign-in tab", () => {
  it("opens the form on the emailed code for everyone, with no next page too", () => {
    search.value = {};
    render(<SignIn />);
    expect(formProps.value).not.toHaveProperty("codeOnly");
    expect(formProps.value?.["startWithCode"]).toBe(true);
  });
});

describe("a fresh sign-in for downloading the keys", () => {
  it("says why a password is not enough, and offers only the code under the buttons", () => {
    search.value = { next: "/account?tab=home", fresh: "keys" };
    render(<SignIn />);
    expect(screen.getByText(/Your password is not enough here/).textContent).toBe(
      "To download your keys, sign in with one of the buttons below or with a code we email you. " +
        "Your password is not enough here, because anyone who got into your account could have changed it.",
    );
    expect(formProps.value?.["codeOnly"]).toBe(true);
    expect(formProps.value?.["next"]).toBe("/account?tab=home");
    expect(screen.getByTestId("buttons")).toBeTruthy();
  });

  it("is an ordinary sign-in without it, and on the new-account tab", () => {
    render(<SignIn />);
    expect(screen.queryByText(/Your password is not enough here/)).toBeNull();
    expect(formProps.value).not.toHaveProperty("codeOnly");
    search.value = { next: "/likes", fresh: "keys", mode: "signup" };
    cleanup();
    render(<SignIn />);
    expect(screen.queryByText(/Your password is not enough here/)).toBeNull();
    expect(formProps.value).not.toHaveProperty("codeOnly");
  });

  it("keeps only the one known value", () => {
    const validate = (
      Route as unknown as { validateSearch: (s: Record<string, unknown>) => unknown }
    ).validateSearch;
    expect(validate({ next: "/a", fresh: "keys" })).toEqual({ next: "/a", fresh: "keys" });
    expect(validate({ next: "/a", fresh: "yes" })).toEqual({ next: "/a" });
  });
});

describe("the page to go on to after a new account confirms its email", () => {
  const KEEP = "/together/r#2a1b&keep=2a1bc&roles=leader";

  it.each([
    ["sign-up", { next: KEEP, mode: "signup" }],
    ["sign-in (a confirmation link sent again)", { next: KEEP }],
  ])("goes to the %s form", (_name, value) => {
    search.value = value;
    render(<SignIn />);
    expect(formProps.value?.["next"]).toBe(KEEP);
  });

  it.each([
    ["no next", { mode: "signup" }],
    ["another site", { next: "https://evil.test/x", mode: "signup" }],
    ["a protocol-relative address", { next: "//evil.test", mode: "signup" }],
  ])("is left out with %s", (_name, value) => {
    search.value = value as Record<string, string>;
    render(<SignIn />);
    expect(formProps.value).not.toHaveProperty("next");
  });
});

describe("someone who has a dating account from another app", () => {
  const CHOICE = "I already have a dating profile from another app";
  const NOTE = "Sign in with your email first. After that you choose where your dating account is.";

  it.each([
    ["sign-in", {}],
    ["new-account", { mode: "signup" }],
    ["sign-in, on the way to another page,", { next: "/likes" }],
  ])("finds the second choice on the %s tab, under the form", (_name, value) => {
    search.value = value as Record<string, string>;
    render(<SignIn />);
    const choice = screen.getByText(CHOICE);
    expect(choice.getAttribute("href")).toBe("/signin?next=%2Fopen-dating");
    const form = screen.getByTestId("form");
    expect(form.compareDocumentPosition(choice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("signs in by emailed code like everyone, and comes back to choose the account's home", () => {
    search.value = { next: "/open-dating" };
    render(<SignIn />);
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(screen.queryByText(CHOICE)).toBeNull();
    expect(formProps.value).toMatchObject({ next: "/open-dating", startWithCode: true });
  });

  it("is not offered while a fresh sign-in for the keys is asked for", () => {
    search.value = { next: "/account", fresh: "keys" };
    render(<SignIn />);
    expect(screen.queryByText(CHOICE)).toBeNull();
  });
});

describe("a build with a join page", () => {
  it("sends new people from the new-account tab there, with no sign-up form and no provider buttons", () => {
    registry.replacement = { to: "/waitlist", label: "Join" };
    search.value = { mode: "signup" };
    render(<SignIn />);
    expect(screen.getByText(/New here\? Start on the join page\./)).toBeTruthy();
    expect(screen.getByText("Join")).toBeTruthy();
    expect(screen.queryByTestId("form")).toBeNull();
    expect(screen.queryByTestId("buttons")).toBeNull();
  });

  it("keeps the sign-in tab as it is", () => {
    registry.replacement = { to: "/waitlist", label: "Join" };
    render(<SignIn />);
    expect(screen.getByTestId("form").textContent).toBe("sign-in form");
    expect(screen.getByTestId("buttons")).toBeTruthy();
  });
});
