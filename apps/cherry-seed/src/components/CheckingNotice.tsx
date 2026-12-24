import type { Me } from "@/lib/cherishly/api";

// Shown to the owner of a profile whose automatic check has not answered yet, and to nobody else:
// `checking` only comes with their own account. Others cannot see the profile until it answers.
export function CheckingNotice({ checking }: { checking: Me["checking"] }) {
  if (!checking) return null;
  return (
    <section className="pl-safety-box" role="status">
      <p>Your profile is being checked and will show shortly.</p>
    </section>
  );
}
