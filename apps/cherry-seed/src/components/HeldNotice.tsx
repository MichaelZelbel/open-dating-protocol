import { SupportEmail } from "./SupportEmail";
import type { Me } from "@/lib/cherishly/api";

// Shown to the owner of a hidden profile, and to nobody else: `held` only comes with their own account.
export function HeldNotice({ held }: { held: Me["held"] }) {
  if (!held) return null;
  return (
    <section className="pl-safety-box" role="status">
      {held.closed ? (
        <>
          <h2>Your profile is hidden for good</h2>
          <p>Your profile broke the terms of use, so it is hidden for good.</p>
        </>
      ) : (
        <>
          <h2>Your profile is hidden while we look at it</h2>
          <p>{held.reason}</p>
          <p>Nobody else sees it in Browse or as a match until then. Your chats stay open.</p>
        </>
      )}
      <p>
        Write to <SupportEmail /> if you want to answer.
      </p>
    </section>
  );
}
