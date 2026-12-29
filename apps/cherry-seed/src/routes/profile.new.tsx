import { appName } from "@/config/settings";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { ProfileWizard } from "@/components/ProfileWizard";
import { profileGates } from "@/extensions/registry";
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
// sign-in (unless a part gates it, see profileGate). An account has one profile, so one that has it is sent to change it instead.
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
  // a build whose profiles are by invitation may stand something in front of the first question
  return profileGates().reduceRight(
    (child, Gate) => <Gate page>{child}</Gate>,
    <>
      <ProfileWizard mode="create" />
      {/* the way back for someone who stopped on the way to the account they already have */}
      {me && !me.household_id ? (
        <p className="pl-fine pl-other-account">
          <Link to="/open-dating">I already have a dating profile from another app</Link>
        </p>
      ) : null}
    </>,
  );
}
