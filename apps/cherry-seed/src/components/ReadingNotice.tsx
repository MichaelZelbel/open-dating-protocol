import { Link } from "@tanstack/react-router";
import { appName } from "@/config/settings";
import type { Me } from "@/lib/cherishly/api";
import { useChatLook } from "@/lib/open-dating/chat-import";
import { CheckingNotice } from "./CheckingNotice";

// Shown to someone who came with a dating account of their own, until their chats were read here once.
// Whom they blocked in another app, and who blocked them there, must not find them here, so the
// database shows them to nobody and nobody to them until then (SPEC.md, "Earlier chats"). It is asked
// again by itself (state/demo.tsx); here stands how it goes, in one sentence.
function ReadingNotice() {
  const { end } = useChatLook();
  return (
    <section className="pl-safety-box" role="status">
      {end === "shut" ? (
        <p>
          Your profile stays hidden until {appName()} can see who you blocked in other dating apps.{" "}
          <Link to="/account">Allow it on this device</Link>
        </p>
      ) : end === "unlinked" ? (
        <p>
          Your profile stays hidden until the dating account behind it is connected and we have
          looked at who is blocked there. Is it your account?{" "}
          <Link to="/open-dating">Finish connecting it</Link>
        </p>
      ) : end === "away" ? (
        <p>
          We cannot reach your dating account right now, so your profile stays hidden until we can.
          We keep trying.
        </p>
      ) : (
        <p>
          We first look at who you blocked in other dating apps. Until that is done, nobody sees
          your profile and you see nobody.
        </p>
      )}
    </section>
  );
}

/** Why the member's own profile does not show yet, when it is one of the two things that pass by themselves. */
export function WaitingNotice({ me }: { me: Me | null }) {
  return me?.reading ? <ReadingNotice /> : <CheckingNotice checking={me?.checking} />;
}
