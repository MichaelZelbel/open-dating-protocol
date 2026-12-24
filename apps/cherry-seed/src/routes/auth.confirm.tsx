import { appName } from "@/config/settings";
import { createFileRoute } from "@tanstack/react-router";
import { ConfirmEmail } from "@/components/ConfirmEmail";

// Where the confirmation email's link lands (src/components/ConfirmEmail.tsx). A link that leads
// on to another page has that page in its path: /auth/confirm/<next> (auth.confirm_.$next.tsx).
export const Route = createFileRoute("/auth/confirm")({
  head: () => ({
    meta: [{ title: `Email confirmed | ${appName()}` }, { name: "robots", content: "noindex" }],
  }),
  component: () => <ConfirmEmail />,
});
