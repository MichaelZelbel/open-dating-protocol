import { appName } from "@/config/settings";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Confirm } from "@/components/Confirm";
import { openerProps, useFocusMoves } from "@/components/confirm-focus";
import { blockHousehold, reportHousehold } from "@/lib/cherishly/api";
import {
  REPORT_KINDS,
  REPORT_KIND_LABEL,
  reportNeedsWords,
  type ReportKind,
} from "@/protocol/report-kinds";
import { useDemo } from "@/state/demo";

// Block and report, from a profile, a conversation or a like received. Blocking hides both
// profiles from each other and closes their chat; a report goes to Cherishly's support, who reads
// it. After a block the page goes to the chats (from a chat) or to Browse (from a profile), since
// what was on screen is gone; `afterBlock="stay"` keeps the person where they are (the likes page).
export function SafetyActions({
  householdId,
  name,
  conversationId,
  afterBlock,
}: {
  householdId: string;
  name: string;
  conversationId?: string | undefined;
  afterBlock?: "/browse" | "/chats" | "stay" | undefined;
}) {
  const { reload, notify } = useDemo();
  const navigate = useNavigate();
  const [mode, setMode] = useState<"none" | "block" | "report">("none");
  const [kind, setKind] = useState<ReportKind | null>(null);
  const [reason, setReason] = useState("");
  const [alsoBlock, setAlsoBlock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // the report form is longer than a question: focus goes to its first heading, and back on closing
  const reportFocus = useFocusMoves(mode === "report" ? `safety-${householdId}-report` : "");

  const done = async (text: string, left: boolean) => {
    await reload();
    notify(text);
    const to = afterBlock ?? (conversationId ? "/chats" : "/browse");
    if (left && to !== "stay") void navigate({ to });
    else setMode("none");
  };

  const block = async () => {
    setBusy(true);
    setError("");
    const r = await blockHousehold(householdId);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    await done(`${name} is blocked. You will not see each other any more.`, true);
  };

  const report = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!kind) return setError("Choose why you are reporting.");
    if (reportNeedsWords(kind) && !reason.trim())
      return setError("Say in a few words what happened.");
    setBusy(true);
    const r = await reportHousehold({
      household_id: householdId,
      reason,
      conversation_id: conversationId,
      block: alsoBlock,
      kind,
    });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setReason("");
    setKind(null);
    await done(
      alsoBlock
        ? `Thank you. Support has your report, and ${name} is blocked.`
        : "Thank you. Support has your report.",
      alsoBlock,
    );
  };

  return (
    <div className="pl-safety">
      {mode === "none" ? (
        <div className="pl-row">
          <button
            type="button"
            className="pl-btn pl-btn-quiet pl-btn-sm"
            {...openerProps(`safety-${householdId}-block`)}
            onClick={() => setMode("block")}
          >
            Block
          </button>
          <button
            type="button"
            className="pl-btn pl-btn-quiet pl-btn-sm"
            {...openerProps(`safety-${householdId}-report`)}
            onClick={() => setMode("report")}
          >
            Report
          </button>
        </div>
      ) : mode === "block" ? (
        <div className="pl-safety-box">
          <Confirm
            openerKey={`safety-${householdId}-block`}
            question={`Block ${name}? You will not see each other in Browse any more, and your chat closes. You can undo it in your account.`}
            yes="Yes, block"
            no="Cancel"
            busy={busy}
            onYes={() => void block()}
            onNo={() => setMode("none")}
          />
        </div>
      ) : (
        <form className="pl-safety-box" onSubmit={(e) => void report(e)} noValidate>
          <fieldset className="pl-fieldset">
            <legend ref={reportFocus as React.RefObject<HTMLLegendElement>} tabIndex={-1}>
              Why are you reporting?
            </legend>
            <div className="pl-report-kinds">
              {REPORT_KINDS.map((k) => (
                <label key={k} className="pl-radio">
                  <input
                    type="radio"
                    name={`report-kind-${householdId}`}
                    value={k}
                    checked={kind === k}
                    onChange={() => setKind(k)}
                  />
                  <span>{REPORT_KIND_LABEL[k]}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <label htmlFor={`report-${householdId}`}>
            {kind && !reportNeedsWords(kind) ? "Anything to add? (optional)" : "What happened?"}
          </label>
          <textarea
            id={`report-${householdId}`}
            rows={4}
            maxLength={1000}
            aria-required={kind === "other"}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <label className="pl-check">
            <input
              type="checkbox"
              checked={alsoBlock}
              onChange={(e) => setAlsoBlock(e.target.checked)}
            />
            <span>Also block {name}</span>
          </label>
          <p className="pl-fine">
            Your report goes to {appName()}&rsquo;s support team
            {conversationId ? ", who may read this chat to look into it" : ""}. {name} is not told
            who reported them.
          </p>
          <div className="pl-row">
            <button type="submit" className="pl-btn pl-btn-ink pl-btn-sm" disabled={busy}>
              Send report
            </button>
            <button
              type="button"
              className="pl-btn pl-btn-ghost pl-btn-sm"
              onClick={() => setMode("none")}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {error ? (
        <p className="pl-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
