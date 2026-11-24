import { appName } from "@/config/settings";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { ProfileWizard } from "@/components/ProfileWizard";
import { householdOfPerson, profileOf } from "@/protocol/ops";
import { useDemo } from "@/state/demo";

export const Route = createFileRoute("/profile/new")({
  head: () => ({
    meta: [
      { title: `Create your profile | ${appName()}` },
      {
        name: "description",
        content:
          "Say who you are, who you would like to meet and what you are open to. One question at a time.",
      },
    ],
  }),
  component: CreateProfile,
});

// Creating the profile, one question per screen. Usable signed out: the last step makes the
// sign-in. An account has one profile, so one that has it is sent to change it instead.
function CreateProfile() {
  const { state, me, ready } = useDemo();
  const navigate = useNavigate();
  const checked = useRef(false);
  useEffect(() => {
    if (checked.current || !ready || !state) return;
    checked.current = true;
    const h = me ? householdOfPerson(state, me.person_id) : null;
    if (h && profileOf(state, h.id)) void navigate({ to: "/profile", replace: true });
  }, [ready, state, me, navigate]);
  return <ProfileWizard mode="create" />;
}
