import { useEffect, useState } from "react";

const WAIT_SECONDS = 60;

/** The seconds left before the same email may be asked for again (0: now), and a way to begin them. */
export function useResendWait(): [number, () => void] {
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (wait <= 0) return undefined;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  return [wait, () => setWait(WAIT_SECONDS)];
}

/**
 * "Wrong address? Change it": on every page that says an email is on its way, because a mistyped
 * address is nowhere else to be corrected. `onChange` brings the form back with what was filled in;
 * the address is ready to be corrected.
 */
export function WrongAddress({ onChange }: { onChange: () => void }) {
  return (
    <>
      Wrong address?{" "}
      <button
        type="button"
        className="pl-linkbtn pl-wrong-address"
        onClick={() => {
          onChange();
          // once the form is back
          setTimeout(() => document.querySelector<HTMLElement>('input[type="email"]')?.focus(), 0);
        }}
      >
        Change it
      </button>
    </>
  );
}

/** Where the email went, and the way back when that is wrong. */
export function SentTo({ email, onChange }: { email: string; onChange: () => void }) {
  return (
    <p className="pl-sent-to">
      Sent to <strong>{email}</strong>. <WrongAddress onChange={onChange} />
    </p>
  );
}
