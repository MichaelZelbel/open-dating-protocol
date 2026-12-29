import { useId, type ReactNode } from "react";
import { useFocusMoves } from "./confirm-focus";

/**
 * A question with a yes and a no, for a step that cannot be undone. Focus goes to the question
 * when it opens and back to the button that opened it when it closes; Escape says no.
 */
export function Confirm({
  openerKey,
  question,
  yes,
  no,
  busy = false,
  danger = true,
  onYes,
  onNo,
  children,
}: {
  openerKey: string;
  question: ReactNode;
  yes: string;
  no: string;
  busy?: boolean;
  danger?: boolean;
  onYes: () => void;
  onNo: () => void;
  /** more words under the question */
  children?: ReactNode;
}) {
  const id = useId();
  const target = useFocusMoves(openerKey);
  return (
    <div
      role="group"
      aria-labelledby={id}
      className="pl-confirm"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) {
          event.stopPropagation();
          onNo();
        }
      }}
    >
      <p id={id} ref={target as React.RefObject<HTMLParagraphElement>} tabIndex={-1}>
        {question}
      </p>
      {children}
      <div className="pl-row">
        <button
          type="button"
          className={`pl-btn pl-btn-sm ${danger ? "pl-btn-danger" : "pl-btn-primary"}`}
          disabled={busy}
          onClick={onYes}
        >
          {yes}
        </button>
        <button type="button" className="pl-btn pl-btn-ghost pl-btn-sm" onClick={onNo}>
          {no}
        </button>
      </div>
    </div>
  );
}
