import type { Household } from "@/protocol/types";
import { accountSections, frontSections, profileBadges } from "./registry";

export function FrontSlots() {
  return (
    <>
      {frontSections().map((Section, i) => (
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
