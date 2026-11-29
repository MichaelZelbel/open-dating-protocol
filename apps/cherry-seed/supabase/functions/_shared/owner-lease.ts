import type { SupabaseClient } from "@supabase/supabase-js";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Claims the per-owner lease (`claim_odp_owner_migration`), waiting up to `waitMs` for another holder to finish.
 * The SQL lease never waits itself, so overlapping requests (a home push, a second tab) would otherwise get an
 * immediate "busy". Returns the claim id, or null when the budget runs out; an rpc error is thrown at once.
 */
export async function claimOwnerLease(
  admin: Pick<SupabaseClient, "rpc">, userId: string,
  { waitMs = 15_000, sleep = wait }: { waitMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<string | null> {
  let waited = 0;
  for (let step = 1; ; step++) {
    const claim = await admin.rpc("claim_odp_owner_migration", { p_user_id: userId });
    if (claim.error) throw claim.error;
    if (claim.data) return claim.data as string;
    if (waited >= waitMs) return null;
    const delay = Math.min(Math.min(250 * step, 1000) + Math.floor(Math.random() * 100), waitMs - waited);
    await sleep(delay);
    waited += delay;
  }
}
