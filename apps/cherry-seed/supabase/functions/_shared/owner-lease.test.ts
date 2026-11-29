import { assertEquals, assertRejects } from "jsr:@std/assert";
import { claimOwnerLease } from "./owner-lease.ts";

function admin(results: Array<{ data: string | null; error?: Error }>) {
  let calls = 0;
  return { rpc: () => Promise.resolve({ data: null, error: null, ...results[Math.min(calls++, results.length - 1)] }) } as never;
}

Deno.test("a free lease is claimed without sleeping", async () => {
  const slept: number[] = [];
  assertEquals(await claimOwnerLease(admin([{ data: "c1" }]), "u", { sleep: (ms) => { slept.push(ms); return Promise.resolve(); } }), "c1");
  assertEquals(slept, []);
});

Deno.test("a busy lease is waited for until it frees up", async () => {
  const slept: number[] = [];
  const claim = await claimOwnerLease(admin([{ data: null }, { data: null }, { data: "c2" }]), "u", {
    sleep: (ms) => { slept.push(ms); return Promise.resolve(); },
  });
  assertEquals(claim, "c2");
  assertEquals(slept.length, 2);
});

Deno.test("the wait is bounded, then the lease is reported busy", async () => {
  let slept = 0;
  assertEquals(await claimOwnerLease(admin([{ data: null }]), "u", { waitMs: 3000, sleep: (ms) => { slept += ms; return Promise.resolve(); } }), null);
  assertEquals(slept, 3000);
});

Deno.test("an rpc error is thrown at once", async () => {
  let slept = 0;
  await assertRejects(() => claimOwnerLease(admin([{ data: null, error: new Error("db") }]), "u", { sleep: (ms) => { slept += ms; return Promise.resolve(); } }), Error, "db");
  assertEquals(slept, 0);
});
