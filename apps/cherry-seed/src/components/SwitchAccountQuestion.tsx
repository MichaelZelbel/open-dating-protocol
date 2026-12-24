import { useEffect, useRef } from "react";
import { useLoginId } from "@/lib/cherishly/use-login-id";
import { useDemo } from "@/state/demo";

// What the link does, in the words of the link the person opened. A confirmation link can be
// someone else's, sent on purpose; a password reset and the bot's link are most often the person's
// own, so they are named plainly without a warning.
const WHAT_IT_DOES = {
  confirm:
    "This link signs you in to the account it was made for, which may be a different one. If someone sent it to you, it may be theirs. Continue as the account in this link?",
  reset: "This link sets a new password for the account it was sent to. Continue with it?",
  telegram:
    "This link signs you in with the Telegram account that asked the bot for it. Continue with it?",
} as const;

/**
 * Asked before a sign-in link (an email link, the Telegram bot's /website link) replaces the login
 * this browser already has. A link can belong to another account: someone may send their own
 * unused link to sign this browser into their account. Nobody is asked who is not signed in; for
 * them the link goes on at once. Which account a link is for is known only once it is used, so the
 * person who opens their own link is asked too.
 */
export function SwitchAccountQuestion({
  link,
  onContinue,
  onStay,
}: {
  link: keyof typeof WHAT_IT_DOES;
  onContinue: () => void;
  onStay: () => void;
}) {
  const login = useLoginId();
  const { me } = useDemo();
  const went = useRef(false);
  useEffect(() => {
    if (login !== null || went.current) return;
    went.current = true;
    onContinue();
  }, [login, onContinue]);

  if (!login)
    return (
      <main id="main" className="pl-page">
        <div className="pl-loading" aria-busy="true">
          <p>Opening the link&hellip;</p>
        </div>
      </main>
    );

  const who = me?.name || me?.email || "";
  return (
    <main id="main" className="pl-page pl-signin">
      <div className="pl-empty">
        <h1>{who ? `You are signed in as ${who}.` : "You are signed in already."}</h1>
        <p>{WHAT_IT_DOES[link]}</p>
        <div className="pl-row">
          <button
            type="button"
            className="pl-btn pl-btn-primary"
            onClick={() => {
              went.current = true;
              onContinue();
            }}
          >
            Continue with this link
          </button>
          <button type="button" className="pl-btn pl-btn-ghost" onClick={onStay}>
            {who ? `Stay signed in as ${who}` : "Stay signed in"}
          </button>
        </div>
      </div>
    </main>
  );
}
