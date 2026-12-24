import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/cherishly/client", () => ({ db: () => ({ auth: {} }) }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));

import { SignInForm, SignUpForm } from "./AccountForms";

// the robot check off, as on a copy with its own backend: nothing else holds the buttons back
beforeEach(() => {
  (window as unknown as { __APP_SETTINGS__: unknown }).__APP_SETTINGS__ = {
    name: "Cherishly",
    mailFrom: "",
    turnstileSiteKey: "",
    signInProviders: [],
  };
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  delete (window as unknown as { __APP_SETTINGS__?: unknown }).__APP_SETTINGS__;
});

// The server's page, as a phone shows it before the app has taken it over: a press there reloaded
// /signin and left the member signed out (old bug lists #134, #147, #154, #163, #173).
function serverPage(node: ReactNode): HTMLElement {
  const box = document.createElement("div");
  box.innerHTML = renderToString(node);
  return box;
}
const button = (box: HTMLElement, name: string) =>
  [...box.querySelectorAll("button")].find((b) => b.textContent === name) as HTMLButtonElement;

describe("sign-in and sign-up forms before the app has taken the page over", () => {
  it("keep the password form's Sign in and the switch to a code unavailable", () => {
    const box = serverPage(<SignInForm onDone={() => {}} startWithCode={false} />);
    expect(button(box, "Sign in").disabled).toBe(true);
    expect(button(box, "Email me a code instead").disabled).toBe(true);
  });

  it("keep Email me a code and the switch to a password unavailable", () => {
    const box = serverPage(<SignInForm onDone={() => {}} />);
    expect(button(box, "Email me a code").disabled).toBe(true);
    expect(button(box, "Sign in with a password instead").disabled).toBe(true);
  });

  it("keep the sign-up button unavailable", () => {
    const box = serverPage(<SignUpForm submitLabel="Create my account" />);
    const submit = box.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
  });

  it("make them available once the app has taken the page over", async () => {
    const node = <SignInForm onDone={() => {}} startWithCode={false} />;
    const box = serverPage(node);
    document.body.appendChild(box);
    await act(async () => {
      hydrateRoot(box, node);
    });
    expect(button(box, "Sign in").disabled).toBe(false);
    expect(button(box, "Email me a code instead").disabled).toBe(false);
  });

  it("are available at once when the form is opened inside the app", () => {
    render(<SignInForm onDone={() => {}} startWithCode={false} />);
    expect((screen.getByRole("button", { name: "Sign in" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});
