// The scheduled run never runs at the same time as a member rescan: while one runs it waits (the
// database keeps new rescans away meanwhile, migration 0082), for a bounded time, then runs.
import { assertEquals } from "jsr:@std/assert";
import { scheduledWait, withSyncLease } from "./index.ts";

type Answer = { run_id: string } | { wait: true } | null;

function database(answers: Answer[]) {
  const calls: { name: string; args: unknown }[] = [];
  const admin = {
    rpc: (name: string, args?: unknown) => {
      calls.push({ name, args });
      const data = name === "claim_scheduled_odp_sync" ? (answers.shift() ?? null) : null;
      return Promise.resolve({ data, error: null });
    },
  };
  return { admin: admin as unknown as Parameters<typeof withSyncLease>[0], calls };
}

async function withQuickWait<T>(maxMs: number, body: () => Promise<T>): Promise<T> {
  const previous = { ...scheduledWait };
  scheduledWait.pollMs = 5;
  scheduledWait.maxMs = maxMs;
  try {
    return await body();
  } finally {
    Object.assign(scheduledWait, previous);
  }
}

Deno.test(
  "the scheduled run waits for a member rescan to finish, then runs and gives its lease back",
  async () => {
    const { admin, calls } = database([{ wait: true }, { wait: true }, { run_id: "run-1" }]);
    let ran = 0;
    const result = await withQuickWait(1_000, () =>
      withSyncLease(admin, () => {
        ran++;
        return Promise.resolve({ updated: 2, failed: 0 });
      }),
    );
    assertEquals(result, { updated: 2, failed: 0 });
    assertEquals(ran, 1);
    assertEquals(
      calls.map((c) => c.name),
      [
        "claim_scheduled_odp_sync",
        "claim_scheduled_odp_sync",
        "claim_scheduled_odp_sync",
        "finish_odp_sync",
      ],
    );
    assertEquals(calls.at(-1)?.args, { p_run_id: "run-1", p_success: true });
  },
);

Deno.test(
  "a rescan that does not finish in time makes the scheduled run skip, not run beside it",
  async () => {
    const { admin, calls } = database(
      Array.from({ length: 1_000 }, () => ({ wait: true as const })),
    );
    let ran = 0;
    const result = await withQuickWait(40, () =>
      withSyncLease(admin, () => {
        ran++;
        return Promise.resolve({ updated: 1, failed: 0 });
      }),
    );
    assertEquals(result, { updated: 0, failed: 0, skipped: true });
    assertEquals(ran, 0);
    assertEquals(
      calls.every((c) => c.name === "claim_scheduled_odp_sync"),
      true,
    );
    assertEquals(calls.length > 1, true, "it asked again while it waited");
  },
);

Deno.test("another scheduled run, or the pause, makes it skip at once", async () => {
  const { admin, calls } = database([null]);
  const result = await withQuickWait(1_000, () =>
    withSyncLease(admin, () => Promise.resolve({ updated: 1, failed: 0 })),
  );
  assertEquals(result, { updated: 0, failed: 0, skipped: true });
  assertEquals(calls.length, 1);
});

Deno.test("a failed run still gives its lease back, marked as not done", async () => {
  const { admin, calls } = database([{ run_id: "run-2" }]);
  let failure: unknown = null;
  try {
    await withSyncLease(admin, () => Promise.reject(new Error("feed down")));
  } catch (error) {
    failure = error;
  }
  assertEquals((failure as Error | null)?.message, "feed down");
  assertEquals(calls.at(-1), {
    name: "finish_odp_sync",
    args: { p_run_id: "run-2", p_success: false },
  });
});
