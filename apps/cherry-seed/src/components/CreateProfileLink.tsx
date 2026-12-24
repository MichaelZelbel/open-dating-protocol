import { Link } from "@tanstack/react-router";
import { createProfileReplacement } from "@/extensions/registry";
import { useDemo } from "@/state/demo";

/**
 * The big "Create your profile" button of the front page. A build whose profiles are by
 * invitation puts its own link in its place for a visitor who is signed out.
 */
export function CreateProfileLink({ className }: { className: string }) {
  const { me } = useDemo();
  const join = me ? undefined : createProfileReplacement();
  return (
    <Link to={join?.to ?? "/profile/new"} className={className}>
      {join?.label ?? "Create your profile"}
    </Link>
  );
}
