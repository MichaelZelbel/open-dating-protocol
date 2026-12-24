import { useEffect, useState } from "react";
import { db } from "./client";

/**
 * The id of the login itself (not the person's id, which changes when an invite is accepted).
 * undefined until the session has been read, then the id or null when nobody is signed in.
 */
export function useLoginId(): string | null | undefined {
  const [id, setId] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void db()
      .auth.getSession()
      .then(({ data }) => alive && setId((current) => current ?? data.session?.user.id ?? null))
      .catch(() => alive && setId((current) => current ?? null));
    const { data } = db().auth.onAuthStateChange((_event, session) => {
      if (alive) setId(session?.user.id ?? null);
    });
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, []);
  return id;
}
