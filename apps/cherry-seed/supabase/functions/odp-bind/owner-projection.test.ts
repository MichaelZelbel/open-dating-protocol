import { assertEquals, assertRejects } from "jsr:@std/assert";
import { withOwnerProjectionLease } from "./index.ts";

const userId = "profile-owner";

Deno.test("managed projection cannot read a profile during retirement", async () => {
  let lease: string | null = "retirement";
  let sourceExists = true;
  const rpc = (name: string, args: Record<string, unknown>) => {
    assertEquals(args.p_user_id, userId);
    if (name === "claim_odp_owner_migration") {
      if (lease) return { data: null, error: null };
      return { data: lease = "projection", error: null };
    }
    assertEquals(name, "finish_odp_owner_migration");
    assertEquals(args.p_claimed, "projection");
    lease = null;
    return { data: null, error: null };
  };
  const admin = { rpc } as unknown as Parameters<typeof withOwnerProjectionLease>[0];
  let reads = 0;
  const project = async () => {
    assertEquals(lease, "projection");
    reads += 1;
    // A source read and its corresponding write can yield between remote calls.
    await Promise.resolve();
    assertEquals(lease, "projection");
    return sourceExists;
  };
  assertEquals(await withOwnerProjectionLease(admin, userId, true, project), null);
  assertEquals(reads, 0);

  sourceExists = false;
  lease = null;
  assertEquals(await withOwnerProjectionLease(admin, userId, true, project), false);
  assertEquals(reads, 1);
  assertEquals(lease, null);
  await assertRejects(() => withOwnerProjectionLease(admin, userId, true, async () => {
    throw new Error("Source read failed");
  }), Error, "Source read failed");
  assertEquals(lease, null);
});
