import { afterEach, describe, expect, it, vi } from "vitest";

import { openAtTopWhenHashNamesNothing } from "./scroll-top";

type Place = { pathname: string; hash: string };
type Listener = (e: { fromLocation?: Place | undefined; toLocation: Place }) => void;

function setup() {
  let listener: Listener = () => {};
  openAtTopWhenHashNamesNothing({
    subscribe: (_event: "onRendered", fn: Listener) => {
      listener = fn;
      return () => {};
    },
  });
  return (from: Place | undefined, to: Place) => listener({ fromLocation: from, toLocation: to });
}

describe("openAtTopWhenHashNamesNothing", () => {
  const scrollTo = vi.fn();
  vi.stubGlobal("scrollTo", scrollTo);
  afterEach(() => {
    scrollTo.mockClear();
    document.body.innerHTML = "";
  });

  it("opens another page at the top when its hash names no element", () => {
    const go = setup();
    go({ pathname: "/together", hash: "" }, { pathname: "/together/c/a", hash: "abc123" });
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it("does not scroll when only the hash of the same page changes", () => {
    const go = setup();
    go({ pathname: "/together/c/a", hash: "abc" }, { pathname: "/together/c/a", hash: "abd" });
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("leaves a real #section link to the router", () => {
    document.body.innerHTML = '<h2 id="section">x</h2>';
    const go = setup();
    go({ pathname: "/a", hash: "" }, { pathname: "/b", hash: "section" });
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("does nothing without a hash (the router resets those) or on the first page", () => {
    const go = setup();
    go({ pathname: "/a", hash: "" }, { pathname: "/b", hash: "" });
    go(undefined, { pathname: "/b", hash: "zzz" });
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
