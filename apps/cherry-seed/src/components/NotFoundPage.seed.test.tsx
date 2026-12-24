import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...rest }: { children: ReactNode; to: string }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/state/demo", () => ({ useDemo: () => ({ me: null, ready: true }) }));
// a build without a second site, as Cherry Seed is
vi.mock("@/extensions/registry", () => ({ siteOf: () => undefined }));

import { NotFoundPage } from "./NotFoundPage";

describe("the page for an address that does not exist, in a build without the Together Test", () => {
  it("offers no link to a page that is not there", () => {
    const { container } = render(<NotFoundPage />);
    expect(container.textContent).not.toContain("Take the Together Test");
    expect(container.querySelector('a[href="/together"]')).toBeNull();
    expect(container.textContent).toContain("Back to the start");
  });
});
