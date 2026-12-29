import type { ReactNode } from "react";
import { CouldNotReach } from "./CouldNotReach";
import { useDemo } from "@/state/demo";

/**
 * What a page shows while the app reads who is signed in and the board. When that did not arrive the
 * wait ends here, with a way to try again: no page says "Opening" for good.
 */
export function StillLoading({
  children,
  heading,
}: {
  /** what is being opened, in words */
  children: ReactNode;
  /** "h2" on a page that shows its own title above */
  heading?: "h1" | "h2" | undefined;
}) {
  const { ready, error, reload } = useDemo();
  if (!ready && error) return <CouldNotReach heading={heading} retry={reload} />;
  return (
    <div className="pl-loading" aria-busy="true">
      <p>{children}</p>
    </div>
  );
}
