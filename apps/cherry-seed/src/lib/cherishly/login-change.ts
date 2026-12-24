/**
 * What an auth event means for the account on screen: "changed" when it is about another login
 * than the one seen before (or nobody, after a login; or a login, after nobody), "same" when it is
 * the same login again, "first" for the first event, when there is nothing to compare with.
 * `from` is the login seen before: undefined before the first event, null for nobody.
 *
 * Supabase reports a login that replaces another one with SIGNED_IN alone, never SIGNED_OUT first
 * (an email link, the Telegram link, a sign-in in another tab). It also says SIGNED_IN for the
 * same login whenever the tab comes back into view. So only the login's id tells the two apart.
 */
export type LoginChange = {
  change: "first" | "same" | "changed";
  from: string | null | undefined;
};

type Session = { user?: { id?: string } | null } | null | undefined;

/** One follower per listener: it remembers the last login it was told about. */
export function followLogin(): (event: string, session: Session) => LoginChange {
  let seen: string | null | undefined;
  return (event, session) => {
    const id = event === "SIGNED_OUT" ? null : (session?.user?.id ?? null);
    const from = seen;
    seen = id;
    if (from === undefined) return { change: event === "SIGNED_OUT" ? "changed" : "first", from };
    return { change: id === from ? "same" : "changed", from };
  };
}
