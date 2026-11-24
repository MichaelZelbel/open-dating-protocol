import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/LegalPage";
import { OperatorNote } from "@/components/OperatorNote";
import { appName } from "@/config/settings";
import { LEGAL_UPDATED } from "@/lib/legal";

// Stand-in for Cherishly's imprint: whoever runs a copy writes their own.
export const Route = createFileRoute("/impressum")({
  head: () => ({ meta: [{ title: `Imprint | ${appName()}` }] }),
  component: Impressum,
});

function Impressum() {
  return (
    <LegalPage title="Imprint" updated={LEGAL_UPDATED}>
      <OperatorNote />
    </LegalPage>
  );
}
