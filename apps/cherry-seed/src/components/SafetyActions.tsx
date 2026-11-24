import { appName } from "@/config/settings";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { blockHousehold, reportHousehold } from "@/lib/cherishly/api";
import { useDemo } from "@/state/demo";

// Block and report, from a profile or a conversation. Blocking hides both profiles from each
// other and closes their chat; a report goes to Cherishly's support, who reads it.
export function SafetyActions({
  householdId,
  name,
  conversationId,
}: {
  householdId: string;
  name: string;
  conversationId?: string | undefined;
}) {
  const { reload, notify } = useDemo();
  const navigate = useNavigate();
  const [mode, setMode] = useState<"none" | "block" | "report">("none");
  const [kind, setKind] = useState<"selling" | "other">("other");
  const [reason, setReason] = useState("");
  const [alsoBlock, setAlsoBlock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const done = async (text: string, left: boolean) => {
    await reload();
    notify(text);
    if (left) void navigate({ to: conversationId ? "/chats" : "/browse" });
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
    if (kind === "other" && !reason.trim()) return setError("Say in a few words what happened.");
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
            onClick={() => setMode("block")}
          >
            Block
          </button>
          <button
            type="button"
            className="pl-btn pl-btn-quiet pl-btn-sm"
            onClick={() => setMode("report")}
          >
            Report
          </button>
        </div>
      ) : mode === "block" ? (
        <div className="pl-safety-box">
          <p>
            Block {name}? You will not see each other in Browse any more, and your chat closes.
            You can undo it in your account.
          </p>
          <div className="pl-row">
            <button
              type="button"
              className="pl-btn pl-btn-danger pl-btn-sm"
              disabled={busy}
              onClick={() => void block()}
            >
              Yes, block
            </button>
            <button
              type="button"
              className="pl-btn pl-btn-ghost pl-btn-sm"
              onClick={() => setMode("none")}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <form className="pl-safety-box" onSubmit={(e) => void report(e)} noValidate>
          <fieldset className="pl-fieldset">
            <legend>Why are you reporting?</legend>
            <label className="pl-check">
              <input
                type="radio"
                name={`report-kind-${householdId}`}
                checked={kind === "selling"}
                onChange={() => setKind("selling")}
              />
              <span>Selling something</span>
            </label>
            <label className="pl-check">
              <input
                type="radio"
                name={`report-kind-${householdId}`}
                checked={kind === "other"}
                onChange={() => setKind("other")}
              />
              <span>Something else</span>
            </label>
          </fieldset>
          <label htmlFor={`report-${householdId}`}>
            {kind === "selling" ? "Anything to add? (optional)" : "What happened?"}
          </label>
          <textarea
            id={`report-${householdId}`}
            rows={4}
            maxLength={1000}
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
