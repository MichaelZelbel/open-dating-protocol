import { settings } from "@/config/settings";
import { SupportEmail } from "./SupportEmail";

/** What the imprint and privacy pages say under an open preset: who runs this site, as its operator set it. */
export function OperatorNote() {
  const { operator } = settings();
  return (
    <>
      {operator ? (
        <p>This site is run by {operator}.</p>
      ) : (
        <p>The operator of this site has not published a full notice yet.</p>
      )}
      <p>
        Contact: <SupportEmail />
      </p>
    </>
  );
}
