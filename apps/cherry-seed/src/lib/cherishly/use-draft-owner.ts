import { useEffect, useState } from "react";

/**
 * Whose words the wizard's in-memory state holds. When the account it was loaded for goes away
 * (signed out, another account) the state is reset with `reset` and `stale` is true in the
 * meantime, so the caller skips every write of that state: it must not be saved again, now
 * marked as a visitor's. A visitor's state (null) is adopted by the first account.
 * `loaded` is the account once the drafts are read; undefined before.
 */
export function useDraftOwner(
  accountId: string | null,
  loaded: boolean,
  reset: () => void,
): { stale: boolean } {
  const [owner, setOwner] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (loaded && owner === undefined) setOwner(accountId);
  }, [loaded, owner, accountId]);
  const stale = typeof owner === "string" && owner !== accountId;
  useEffect(() => {
    if (stale) {
      reset();
      setOwner(accountId);
    } else if (owner === null && accountId !== null) setOwner(accountId);
    // reset is a fresh function every render; only a change of who is signed in matters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stale, owner, accountId]);
  return { stale };
}
