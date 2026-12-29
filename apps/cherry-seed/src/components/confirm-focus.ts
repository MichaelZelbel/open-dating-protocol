import { useEffect, useRef } from "react";

/** Put these on the button that opens a question, so focus can go back to it when the question closes. */
export const openerProps = (key: string) => ({ "data-confirm-opener": key });

/**
 * Moves focus to `target` when the thing it belongs to appears, and back to the button marked with
 * `openerProps(key)` when it goes away. That button is looked up again then, because the page often
 * draws it anew. Focus is only taken back when nothing else holds it, so a page the member moved on
 * to keeps what they chose.
 */
export function useFocusMoves(openerKey: string) {
  const target = useRef<HTMLElement | null>(null);
  useEffect(() => {
    // an empty key: there is nothing open to move focus for
    if (!openerKey) return undefined;
    target.current?.focus();
    return () => {
      const holder = document.activeElement;
      if (holder && holder !== document.body && document.contains(holder)) return;
      const back = Array.from(document.querySelectorAll<HTMLElement>("[data-confirm-opener]")).find(
        (el) => el.getAttribute("data-confirm-opener") === openerKey,
      );
      back?.focus();
    };
  }, [openerKey]);
  return target;
}
