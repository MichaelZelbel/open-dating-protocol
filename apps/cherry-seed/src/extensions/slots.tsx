import type { ReactNode } from "react";
import type { Household } from "@/protocol/types";
import type { NoProfileProps } from "./types";
import {
  accountSections,
  frontClosingSections,
  frontSections,
  noProfileGate,
  profileBadges,
} from "./registry";

export function FrontSlots() {
  return (
    <>
      {frontSections().map((Section, i) => (
        <Section key={i} />
      ))}
    </>
  );
}

export function FrontClosingSlots() {
  return (
    <>
      {frontClosingSections().map((Section, i) => (
        <Section key={i} />
      ))}
    </>
  );
}

export function AccountSlots() {
  return (
    <>
      {accountSections().map((Section, i) => (
        <Section key={i} />
      ))}
    </>
  );
}

export function ProfileBadgeSlots({ household }: { household: Household }) {
  return (
    <>
      {profileBadges().map((Badge, i) => (
        <Badge key={i} household={household} />
      ))}
    </>
  );
}

/** A place that offers "Create your profile": a build with invitations may say something else instead. */
export function NoProfile(props: NoProfileProps): ReactNode {
  const Gate = noProfileGate();
  if (Gate && !props.hasProfile) return <Gate {...props} />;
  return <>{props.children}</>;
}
