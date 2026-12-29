import { useEffect, useRef, useState } from "react";
import { appName } from "@/config/settings";

/** "Try again", busy for as long as the new try runs. */
export function TryAgain({ retry, small }: { retry: () => Promise<unknown>; small?: boolean }) {
  const [trying, setTrying] = useState(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return (
    <button
      type="button"
      className={small ? "pl-btn pl-btn-ghost pl-btn-sm" : "pl-btn pl-btn-ink"}
      disabled={trying}
      onClick={() => {
        setTrying(true);
        void retry().finally(() => {
          if (here.current) setTrying(false);
        });
      }}
    >
      {trying ? "Trying again\u2026" : "Try again"}
    </button>
  );
}

/**
 * What a page shows when the connection was lost before it could read anything: never that the thing
 * is gone, because nobody knows that yet. For answers with the code `network`.
 */
export function CouldNotReach({
  retry,
  title,
  heading: Heading = "h1",
}: {
  retry: () => Promise<unknown>;
  title?: string;
  heading?: "h1" | "h2" | undefined;
}) {
  return (
    <div className="pl-empty">
      <Heading>{title ?? `Could not reach ${appName()}.`}</Heading>
      <p role="alert">Check your connection, then try again.</p>
      <div className="pl-row">
        <TryAgain retry={retry} />
      </div>
    </div>
  );
}
