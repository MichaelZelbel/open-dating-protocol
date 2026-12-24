import { afterEach, describe, expect, it, vi } from "vitest";
import { keepAlive, setRequestContext } from "./request-context";

afterEach(() => setRequestContext(undefined));

describe("the request's waitUntil", () => {
  it("hands work to the worker's waitUntil of the current request", () => {
    const waitUntil = vi.fn();
    setRequestContext({ waitUntil });
    const work = Promise.resolve();
    expect(keepAlive(work)).toBe(true);
    expect(waitUntil).toHaveBeenCalledWith(work);
  });

  it("takes nothing where there is no waitUntil, or when it refuses", () => {
    setRequestContext(undefined);
    expect(keepAlive(Promise.resolve())).toBe(false);
    setRequestContext({});
    expect(keepAlive(Promise.resolve())).toBe(false);
    setRequestContext({
      waitUntil: () => {
        throw new Error("the request is over");
      },
    });
    expect(keepAlive(Promise.resolve())).toBe(false);
  });
});
