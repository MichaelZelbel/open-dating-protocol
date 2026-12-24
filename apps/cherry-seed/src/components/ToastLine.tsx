import { useContext } from "react";
import { ToastContext } from "@/state/toast";

// The one place for short notices, right behind the header. It is always in the page, also when it is
// empty: a screen reader reads out only what changes in a region it knows already. On a phone it is a
// line of its own there, so it pushes the page down and covers neither the title nor a button.
export function ToastLine() {
  const toast = useContext(ToastContext);
  return (
    <div className="pl-toast-region" role="status" aria-live="polite">
      {toast ? (
        <p className="pl-toast" key={toast.id}>
          {toast.text}
        </p>
      ) : null}
    </div>
  );
}
