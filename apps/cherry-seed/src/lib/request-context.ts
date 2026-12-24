// The worker's execution context for the request being served, kept the way the host's environment
// is (config/settings.ts setHostEnv): src/server.ts hands it over at the start of every request.
// `waitUntil` lets work that must not delay the answer (a count) finish after the response is sent.
// Where the runtime has none (tests, other runtimes) there is nothing to hand work to, and callers
// fall back to waiting a short while themselves.
type Context = { waitUntil?: (work: Promise<unknown>) => void };

let current: Context | undefined;

export function setRequestContext(ctx: unknown): void {
  current =
    typeof ctx === "object" && ctx !== null && typeof (ctx as Context).waitUntil === "function"
      ? (ctx as Context)
      : undefined;
}

/**
 * Hands `work` to the request's `waitUntil`. True when the runtime took it (the caller need not
 * wait), false when there is none or it refused.
 */
export function keepAlive(work: Promise<unknown>): boolean {
  try {
    const ctx = current;
    if (!ctx?.waitUntil) return false;
    ctx.waitUntil.call(ctx, work);
    return true;
  } catch {
    return false;
  }
}
