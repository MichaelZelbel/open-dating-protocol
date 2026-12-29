import { appName } from "@/config/settings";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { WaitingNotice } from "@/components/ReadingNotice";
import { HeldNotice } from "@/components/HeldNotice";
import { ProfileWizard } from "@/components/ProfileWizard";
import { householdOfPerson, profileOf } from "@/protocol/ops";
import { useDemo, useRequireSignIn } from "@/state/demo";
import { StillLoading } from "@/components/StillLoading";

export const Route = createFileRoute("/profile/")({
  head: () => ({
    meta: [
      { title: `My profile | ${appName()}` },
      {
        name: "description",
        content: "Your profile with everything it says filled in: change what you like and save.",
      },
    ],
  }),
  component: MyProfile,
});

// The account's one profile, every stored value filled in. Without a profile yet, create it.
export function MyProfile() {
  const { state, me, profileCurrent } = useDemo();
  const allowed = useRequireSignIn();
  const navigate = useNavigate();
  const h = state && me ? householdOfPerson(state, me.person_id) : null;
  const missing = Boolean(allowed && profileCurrent && state && me && !(h && profileOf(state, h.id)));
  useEffect(() => {
    if (missing) void navigate({ to: "/profile/new", replace: true });
  }, [missing, navigate]);
  if (!allowed || !state || missing) {
    return (
      <main id="main" className="pl-page">
        <StillLoading>Opening your profile&hellip;</StillLoading>
      </main>
    );
  }
  return (
    <main id="main" className="pl-page pl-wizard pl-editor">
      {!profileCurrent ? (
        <p className="pl-loading" role="status">Checking your latest profile&hellip;</p>
      ) : null}
      <HeldNotice held={me?.held} />
      <WaitingNotice me={me} />
      <div inert={!profileCurrent}>
        <ProfileWizard
          key={profileCurrent ? "current" : "preview"}
          mode="edit"
          waiting={!profileCurrent}
        />
      </div>
    </main>
  );
}
