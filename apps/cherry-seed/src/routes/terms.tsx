import { appName, settings } from "@/config/settings";
import { OperatorNote } from "@/components/OperatorNote";
import { SupportEmail } from "@/components/SupportEmail";
import { createFileRoute, Link } from "@tanstack/react-router";
import { LegalPage } from "@/components/LegalPage";
import { OPERATOR as O, TERMS_UPDATED } from "@/lib/legal";

export const Route = createFileRoute("/terms")({
  head: () => ({ meta: [{ title: `Terms of use | ${appName()}` }] }),
  component: Terms,
});

function Terms() {
  return (
    <LegalPage title="Terms of use" updated={TERMS_UPDATED}>
      <p>{appName()} is for people meeting people. No profile may advertise or sell anything.</p>

      <h2>1. What that covers</h2>
      <p>Offering or asking for anything paid is not allowed. That includes:</p>
      <ul>
        <li>paid sex;</li>
        <li>erotic or tantra massage for money;</li>
        <li>escort or companion services;</li>
        <li>coaching or sessions;</li>
        <li>paid events, or events with an entry fee;</li>
        <li>links to paid content or shops, also OnlyFans-style pages;</li>
        <li>referral codes;</li>
        <li>money, donations, gifts or tributes in exchange for meeting.</li>
      </ul>
      <p>A profile holds no links to anything paid.</p>

      <h2>2. How profiles are checked</h2>
      <p>
        Members can report a profile. Profiles are also checked by an automatic check. When two
        members report a profile for selling something, it is hidden while we look at it.
      </p>

      <h2>3. What happens on a breach</h2>
      <p>
        The profile is hidden at once and the account is closed. The owner of a hidden profile is
        told why, by email and on their profile page, and can answer by writing to <SupportEmail />.
      </p>

      <h2>4. Who can use {appName()}</h2>
      <p>
        {appName()} is for adults only (18+), with one account for each profile. How your data is
        kept is in the <Link to="/privacy">privacy policy</Link>.
      </p>

      <h2>5. Who runs {appName()}</h2>
      {settings().legal === "operator" ? (
        <OperatorNote />
      ) : (
        <p>
          {O.name}, {O.street}, {O.city}, {O.country}
          <br />
          Email: <SupportEmail />
        </p>
      )}

      <h2>6. Founding memberships</h2>
      <p>
        A founding membership is free for twelve months. After that the founding price is half the
        normal price, for life. A founding link works five times.
      </p>
    </LegalPage>
  );
}
