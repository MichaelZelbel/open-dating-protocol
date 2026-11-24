import { afterEach, describe, expect, it } from "vitest";

import { getRouter } from "@/router";

const routerKeys = () =>
  Object.keys(sessionStorage).filter((key) => key.startsWith("tsr-scroll-restoration"));

// TanStack Router's scroll restoration saves every page's scroll position to sessionStorage
// (key `tsr-scroll-restoration-v1_3`) when the page is hidden. The site keeps it off, so a
// visitor's browser holds nothing they did not choose to keep. The router still resets scroll
// to the top on navigation without it.
describe("Site router storage", () => {
  afterEach(() => sessionStorage.clear());

  it("keeps scroll restoration off", () => {
    expect(getRouter().options.scrollRestoration).toBe(false);
  });

  it("stores no scroll key in sessionStorage when the visitor leaves the page", () => {
    sessionStorage.setItem("unrelated", "kept");
    getRouter();

    window.dispatchEvent(new Event("pagehide"));

    expect(routerKeys()).toEqual([]);
    expect(sessionStorage.getItem("unrelated")).toBe("kept");
  });
});
