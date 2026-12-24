// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cameBackEmptyHanded,
  holdAccountReturn,
  LEAVING_KEY,
  noteLeaving,
  takeAccountReturn,
} from "./account-return";

const go = (address: string) => window.history.replaceState(null, "", address);

beforeEach(() => {
  takeAccountReturn();
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe("the answer of an account's home", () => {
  it("is taken out of the address before anything else reads it, and given out once", () => {
    go("/open-dating#state=s1&iss=https%3A%2F%2Fhome.example&code=secret");
    holdAccountReturn();
    expect(window.location.href).not.toContain("secret");
    expect(window.location.pathname + window.location.hash).toBe("/open-dating");
    const answer = takeAccountReturn();
    expect(answer?.get("code")).toBe("secret");
    expect(answer?.get("iss")).toBe("https://home.example");
    expect(takeAccountReturn()).toBeNull();
  });

  it("is read from the query too, and leaves the rest of the address alone", () => {
    go("/open-dating?repair=1&state=s1&error=access_denied&error_description=No#main");
    holdAccountReturn();
    expect(window.location.search + window.location.hash).toBe("?repair=1#main");
    expect(takeAccountReturn()?.get("error")).toBe("access_denied");
  });

  it.each([
    "/signin?state=s1&code=abc",
    "/open-dating?code=abc",
    "/open-dating#access_token=abc&type=magiclink",
  ])("is not looked for in %s", (address) => {
    go(address);
    holdAccountReturn();
    expect(takeAccountReturn()).toBeNull();
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(address);
  });
});

describe("a window closed at the home's page", () => {
  it("is noticed once, by the person who left", () => {
    noteLeaving("login-one");
    expect(cameBackEmptyHanded("login-one")).toBe(true);
    expect(cameBackEmptyHanded("login-one")).toBe(false);
    noteLeaving("login-one");
    expect(cameBackEmptyHanded("login-two")).toBe(false);
    expect(window.localStorage.getItem(LEAVING_KEY)).toBeNull();
  });

  it("is forgotten after an hour", () => {
    vi.useFakeTimers();
    noteLeaving("login-one");
    vi.advanceTimersByTime(61 * 60_000);
    expect(cameBackEmptyHanded("login-one")).toBe(false);
  });
});
