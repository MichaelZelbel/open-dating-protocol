import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundPage } from "./NotFoundPage";

const mocks = vi.hoisted(() => ({
  demo: { me: null as { person_id: string } | null, ready: true },
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...rest }: { children: ReactNode; to: string }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/state/demo", () => ({ useDemo: () => mocks.demo }));

describe("the page for an address that does not exist", () => {
  beforeEach(() => {
    mocks.demo = { me: null, ready: true };
  });

  it("keeps Cherishly's own words and, for togethertest.org, has the test's own with no logo or sign-in", () => {
    const { container } = render(<NotFoundPage />);
    const app = container.querySelector(".pl-site-app")!;
    const own = container.querySelector(".pl-site-own")!;
    expect(app.querySelector("img")).not.toBeNull();
    expect(app.textContent).toContain("Sign in");
    expect(own.querySelector("img")).toBeNull();
    expect(own.textContent).not.toMatch(/sign in|cherishly/i);
    expect(own.querySelector("h1")?.textContent).toBe("This page does not exist.");
  });

  it("offers a signed-in member only the way back, never Sign in", () => {
    mocks.demo = { me: { person_id: "p_mira" }, ready: true };
    const { container } = render(<NotFoundPage />);
    const app = container.querySelector(".pl-site-app")!;
    expect(app.textContent).toContain("Back to the start");
    expect(app.textContent).not.toMatch(/sign in/i);
    expect(app.querySelector('a[href="/signin"]')).toBeNull();
  });

  it("offers Sign in only once it is known that nobody is signed in", () => {
    mocks.demo = { me: null, ready: false };
    const { container } = render(<NotFoundPage />);
    expect(container.querySelector('.pl-site-app a[href="/signin"]')).toBeNull();
  });
});
