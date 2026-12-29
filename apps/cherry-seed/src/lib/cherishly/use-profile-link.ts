import { useEffect, useState } from "react";
import { LAB_ENABLED } from "@/lib/open-dating/auth";
import { db } from "./client";

/** true or false once it is known, null while it is asked, "failed" while the server gives no answer. */
export type ProfileLink = boolean | null | "failed";

const ASK_AGAIN_MS = 15_000;

/**
 * Whether the profile has its link to the member's own account, which Browse needs before anyone can
 * see it. Without an answer it asks again by itself, for as long as the page is open.
 */
export function useProfileLinked(householdId: string | null | undefined): ProfileLink {
  const [linked, setLinked] = useState<ProfileLink>(null);
  useEffect(() => {
    if (!householdId || LAB_ENABLED) return;
    let alive = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      let answer: ProfileLink = "failed";
      try {
        const { data, error } = await db().rpc("my_odp_link");
        if (!error) answer = typeof data?.did === "string" && data.did.length > 0;
      } catch {
        // no answer at all, the same as an error
      }
      if (!alive) return;
      setLinked(answer);
      if (answer === "failed") again = setTimeout(() => void ask(), ASK_AGAIN_MS);
    };
    setLinked(null);
    void ask();
    return () => {
      alive = false;
      clearTimeout(again);
    };
  }, [householdId]);
  return LAB_ENABLED && householdId ? true : linked;
}
