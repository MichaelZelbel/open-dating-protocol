import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/LegalPage";
import { OperatorNote } from "@/components/OperatorNote";
import { appName } from "@/config/settings";
import { PRIVACY_UPDATED } from "@/lib/legal";

// Stand-in for Cherishly's privacy policy: whoever runs a copy writes their own.
export const Route = createFileRoute("/privacy")({
  head: () => ({ meta: [{ title: `Privacy policy | ${appName()}` }] }),
  component: Privacy,
});

function Privacy() {
  return (
    <LegalPage title="Privacy policy" updated={PRIVACY_UPDATED}>
      <OperatorNote />
      <p>
        Your chats are kept in this app&rsquo;s database and also in the dating account of both
        people, so you can take them along to another app. They are not end-to-end encrypted: whoever
        runs the home of an account, its backup home or this app can technically read them.
      </p>
    </LegalPage>
  );
}
