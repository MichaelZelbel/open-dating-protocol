import { appName } from "@/config/settings";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";
import {
  Assistant,
  Couples,
  FinalCall,
  Places,
  Steps,
  Together,
  WhoIsHere,
} from "@/components/FrontSections";
import { FrontClosingSlots, FrontSlots } from "@/extensions/slots";
import { Hero } from "@/components/Hero";
import { Dashboard } from "@/components/Dashboard";
import { useDemo } from "@/state/demo";
import { StillLoading } from "@/components/StillLoading";

const TITLE = `${appName()}: find your kind of together`;
const DESCRIPTION =
  "Dating for every kind of together: singles, couples and groups, every gender and orientation, in person or in VR. You only meet people who want what you want.";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { name: "twitter:title", content: TITLE },
      { name: "twitter:description", content: DESCRIPTION },
    ],
  }),
  component: Index,
});

function Index() {
  const { ready, me, state } = useDemo();
  useEffect(() => {
    if (ready) document.documentElement.removeAttribute("data-auth-hint");
  }, [ready]);
  if (me && state) return <Dashboard />;
  if (me) {
    return (
      <main id="main" className="pl-page">
        <div className="pl-loading" aria-busy="true">
          <p>Opening your dashboard&hellip;</p>
        </div>
      </main>
    );
  }
  return (
    <>
      <main id="main" className="pl-front">
        <Hero />
        <Together />
        <FrontSlots />
        <Steps />
        <WhoIsHere />
        <Couples />
        <Assistant />
        <Places />
        <FrontClosingSlots />
        <FinalCall />
      </main>
      {!ready ? (
        <div className="pl-page pl-auth-hint">
          <StillLoading>Opening {appName()}&hellip;</StillLoading>
        </div>
      ) : null}
    </>
  );
}
