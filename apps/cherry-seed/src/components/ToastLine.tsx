import { useContext, useEffect, useRef } from "react";
import { ToastContext } from "@/state/toast";

// The one place for short notices, right behind the header. It is always in the page, also when it is
// empty: a screen reader reads out only what changes in a region it knows already. On a phone it is a
// line of its own there, so it pushes the page down and covers neither the title nor a button.
// An error stays until it is closed, so somebody who reads slowly, or looks away, still gets it.
export function ToastLine() {
  const { toasts, close } = useContext(ToastContext);
  // where the keyboard was when the last notice came: closing it with the keyboard goes back there
  const before = useRef<Element | null>(null);
  const newest = toasts.at(-1)?.id;
  useEffect(() => {
    if (newest !== undefined) before.current = document.activeElement;
  }, [newest]);
  return (
    // only the new notice is read out, not again the ones that still stand there
    <div className="pl-toast-region" role="status" aria-live="polite" aria-atomic="false">
      {toasts.map((t) =>
        t.kind === "short" ? (
          <p className="pl-toast" key={t.id}>
            {t.text}
          </p>
        ) : (
          <div className="pl-toast pl-toast-stays" key={t.id}>
            <p>{t.text}</p>
            <button
              type="button"
              onClick={(e) => {
                close(t.id);
                // pressed with the keyboard: a click by finger or mouse counts at least one
                if (e.detail === 0 && before.current instanceof HTMLElement) before.current.focus();
              }}
            >
              Close
            </button>
          </div>
        ),
      )}
    </div>
  );
}
