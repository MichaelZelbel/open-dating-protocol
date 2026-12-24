import { createFileRoute } from "@tanstack/react-router";
import { ConnectAccount } from "@/components/ConnectAccount";
import { appName } from "@/config/settings";

// "Use the dating account you already have" (issue #331): reached from the sign-in page, and the page
// an account's home sends its owner back to. A profile from the first months is repaired here too;
// repair=1 opens that part for a member the support sends here.
export const Route = createFileRoute("/open-dating")({
  validateSearch: (s: Record<string, unknown>): { repair?: 1 } =>
    s["repair"] === 1 || s["repair"] === "1" ? { repair: 1 } : {},
  head: () => ({
    meta: [
      { title: `Use the dating account you already have | ${appName()}` },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: OpenDating,
});

function OpenDating() {
  const { repair } = Route.useSearch();
  return <ConnectAccount repair={repair === 1} />;
}
