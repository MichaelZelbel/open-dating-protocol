import { useSyncExternalStore } from "react";

const unchanging = () => () => {};

/**
 * False in the server's page and while the browser takes it over, true from then on. A form's
 * buttons wait for it: pressed before, a submit only reloads the page (with what was typed lost)
 * and a toggle does nothing, so the button stays unavailable until it can work.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    unchanging,
    () => true,
    () => false,
  );
}
