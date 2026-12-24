import { appName } from "@/config/settings";
import { createFileRoute } from "@tanstack/react-router";
import { ConfirmEmail } from "@/components/ConfirmEmail";
import { nextFromSegment } from "@/lib/auth-next";

// A confirmation link that leads on to the page the sign-up began from: /auth/confirm/<next>, the
// page's path in base64url (src/lib/auth-next.ts says why it is in the path, not in a query).
export const Route = createFileRoute("/auth/confirm_/$next")({
  head: () => ({
    meta: [{ title: `Email confirmed | ${appName()}` }, { name: "robots", content: "noindex" }],
  }),
  component: ConfirmAndGoOn,
});

function ConfirmAndGoOn() {
  const { next } = Route.useParams();
  return <ConfirmEmail next={nextFromSegment(next)} />;
}
