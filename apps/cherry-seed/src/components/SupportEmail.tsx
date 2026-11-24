import { settings } from "@/config/settings";

/** The support address as a mail link, or a plain words when this site has none. */
export function SupportEmail() {
  const { supportEmail } = settings();
  if (!supportEmail) return <>the operator of this site</>;
  return <a href={`mailto:${supportEmail}`}>{supportEmail}</a>;
}
