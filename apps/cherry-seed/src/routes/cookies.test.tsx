import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { StoredEntry } from "@/extensions/types";

const site = vi.hoisted(() => ({ legal: "operator", parts: [] as unknown[] }));
vi.mock("@/config/settings", async (orig) => {
  const real = await orig<typeof import("@/config/settings")>();
  return { ...real, settings: () => ({ ...real.settings(), legal: site.legal }) };
});
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  createFileRoute: () => () => ({}),
}));
vi.mock("@/extensions/registry", async (orig) => ({
  ...(await orig<object>()),
  storedEntries: (own: StoredEntry[]) => [...own, ...(site.parts as StoredEntry[])],
}));

import { Cookies } from "./cookies";

const table = () => render(<Cookies />).container.querySelector("tbody")!.textContent;

describe("the cookie page", () => {
  it("lists only what the app itself stores, when somebody else runs it without other parts", () => {
    site.legal = "operator";
    site.parts = [];
    const text = table();
    expect(text).toContain("Keeps you signed in");
    expect(text).not.toMatch(/Lovable|Cloudflare|Together|Bluesky|link to this site/);
  });

  it("adds what a part of the build stores", () => {
    site.parts = [
      {
        name: "a-part",
        who: "This site",
        purpose: "Keeps a test",
        life: "A day",
        kind: "Necessary",
      },
    ];
    expect(table()).toContain("Keeps a test");
  });

  it("names the host's cookies on Cherishly's own site", () => {
    site.legal = "cherishly";
    expect(table()).toMatch(/__cf_bm.*__dpl/);
  });
});
