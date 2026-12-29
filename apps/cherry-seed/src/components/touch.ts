import { useSyncExternalStore } from "react";

const QUERY = "(pointer: coarse)";
const watch = (changed: () => void) => {
  const m = window.matchMedia(QUERY);
  m.addEventListener("change", changed);
  return () => m.removeEventListener("change", changed);
};

/** Whether this device is used with a finger first: a phone or a tablet, whose keyboard has no
 * Shift and Enter together. False on the server. */
export function useTouch(): boolean {
  return useSyncExternalStore(
    watch,
    () => window.matchMedia(QUERY).matches,
    () => false,
  );
}
