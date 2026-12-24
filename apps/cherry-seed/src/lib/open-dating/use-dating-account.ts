import { useEffect, useState } from "react";
import { restoreSpace } from "./auth";
import { ACCOUNT_CHANGED, myDatingAccount, type DatingAccount } from "./own-account";

/** `open`: this browser may write to the account. Asked only for an account of the member's own. */
export type AccountHere = DatingAccount & { open: boolean };

async function look(): Promise<AccountHere | null> {
  const account = await myDatingAccount();
  if (!account) return null;
  if (account.state === "managed") return { ...account, open: true };
  if (account.state === "own_password") return { ...account, open: false };
  return { ...account, open: Boolean(await restoreSpace()) };
}

/** The signed-in member's dating account; undefined until it is known, null when there is none. */
export function useDatingAccount(personId: string | undefined): AccountHere | null | undefined {
  const [account, setAccount] = useState<AccountHere | null | undefined>(undefined);
  useEffect(() => {
    setAccount(undefined);
    if (!personId) return;
    let round = 0;
    const read = () => {
      const mine = ++round;
      void look()
        .then((found) => mine === round && setAccount(found))
        // not known: nothing is claimed about the account, and nothing is asked of its owner
        .catch(() => mine === round && setAccount(undefined));
    };
    read();
    window.addEventListener(ACCOUNT_CHANGED, read);
    return () => {
      round = -1;
      window.removeEventListener(ACCOUNT_CHANGED, read);
    };
  }, [personId]);
  return account;
}
