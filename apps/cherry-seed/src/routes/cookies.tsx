import { appName } from "@/config/settings";
import { storageKeyLabel } from "@/lib/storage-key-label";
import { createFileRoute } from "@tanstack/react-router";
import { countsVisits } from "@/components/counts-visits";
import { LegalPage } from "@/components/LegalPage";
import { storedEntries } from "@/extensions/registry";
import type { StoredEntry } from "@/extensions/types";
import { openConsentSettings } from "@/lib/consent";
import { COOKIES_UPDATED } from "@/lib/legal";
import { SupportEmail } from "@/components/SupportEmail";

export const Route = createFileRoute("/cookies")({
  head: () => ({ meta: [{ title: `Cookie policy | ${appName()}` }] }),
  component: Cookies,
});

// What the host of Cherishly's own site sets; somebody else's app runs on a server of its own. The lifetimes
// were measured on teachitonce.com, which runs on the same host. Re-measure them on this site after it is published.
const HOST_ROWS: StoredEntry[] = [
  {
    name: "__cf_bm",
    who: "Cloudflare (for our host)",
    purpose: "Tells real visitors apart from automated bots",
    life: "30 minutes",
    kind: "Necessary",
  },
  {
    name: "__dpl",
    who: "Lovable (our host)",
    purpose: "Serves every page from the same version of the site",
    life: "24 hours",
    kind: "Necessary",
  },
];

// What the app itself stores. A part that is not in every build names its own (Extension.stored).
const ROWS: StoredEntry[] = [
  {
    name: "cherishly-auth",
    who: "This site (local storage, not a cookie)",
    purpose: "Keeps you signed in: a sign-in token valid for one hour and the token that renews it",
    life: "Until you sign out",
    kind: "Necessary",
  },
  {
    name: "cherishly-consent",
    who: "This site (local storage, not a cookie)",
    purpose: "Remembers your cookie choice",
    life: "Until you change it or clear your browser data",
    kind: "Necessary",
  },
  {
    name: "cherishly-listing-draft",
    who: "This site (local storage, not a cookie)",
    purpose: "Keeps the profile you are writing, so a reload does not lose it",
    life: "Until the profile is on, or you clear your browser data",
    kind: "Necessary",
  },
  {
    name: "cherishly-picture-draft",
    who: "This site (local storage, not a cookie)",
    purpose: "Keeps the picture you chose for a new profile, so a reload does not lose it",
    life: "Until the profile is on, you sign out, or you clear your browser data",
    kind: "Necessary",
  },
  {
    name: "cherishly-gallery-draft",
    who: "This site (IndexedDB, not a cookie)",
    purpose: "Keeps the photos and videos you chose for your gallery until it has saved",
    life: "Until the gallery has saved, you sign out, or you clear your browser data",
    kind: "Necessary",
  },
  {
    name: "cherishly-draft-owner",
    who: "This site (local storage, not a cookie)",
    purpose:
      "Notes which account a profile draft belongs to, so the next person on this browser never sees it. Holds an account number only",
    life: "Until the draft is gone",
    kind: "Necessary",
  },
  {
    name: "cherishly-account-leaving",
    who: "This site (local storage, not a cookie)",
    purpose:
      "Notes that you left for the home of your own dating account, so this site can tell you when the sign-in there was not finished. Holds an account number and the time only",
    life: "Until you come back, or you sign out",
    kind: "Necessary",
  },
  {
    name: "cherishly-allow-later",
    who: "This site (session storage, not a cookie)",
    purpose: "Remembers that you chose Not now when asked to allow this site again",
    life: "Until you close the tab",
    kind: "Necessary",
  },
  {
    name: "@@atproto/oauth-client-browser",
    who: "This site (local storage and IndexedDB, not a cookie)",
    purpose:
      "Only when you use a dating account of your own: the permission you gave this site at your account's home",
    life: "Until you sign out, or two weeks",
    kind: "Necessary",
  },
  {
    name: "cherishly-last-account",
    who: "This site (local storage, not a cookie)",
    purpose:
      "Notes the account last signed in here, so a different sign-in removes what the earlier person left. Holds an account number only",
    life: "Until you sign out",
    kind: "Necessary",
  },
  {
    name: "odp_import_owner:…",
    who: "This site (session storage, not a cookie)",
    purpose:
      "Remembers which portable profile you chose to bring in, while you go on to make a listing",
    life: "Until you close the tab",
    kind: "Necessary",
  },
  {
    name: "cherishly-consent-v",
    who: "This site (local storage, not a cookie)",
    purpose: "Remembers which wording of the cookie banner your choice was given under",
    life: "Until you change your choice or clear your browser data",
    kind: "Necessary",
  },
  {
    name: "cherishly-adults-only",
    who: "This site (local storage, not a cookie)",
    purpose:
      "Set when a date of birth under 18 is entered in a sign-up form: the form is not shown again for a day. Holds no date and no age. Never sent",
    life: "24 hours",
    kind: "Necessary",
  },
];

export function Cookies() {
  // a site that counts no visits asks nothing, so nothing here speaks of "Accept all"
  const asks = countsVisits();
  const stored = storedEntries(asks ? [...HOST_ROWS, ...ROWS] : ROWS);
  const rows = asks ? stored : stored.filter((r) => r.kind === "Necessary");
  return (
    <LegalPage title="Cookie policy" updated={COOKIES_UPDATED}>
      <p>
        Cookies are small text files a website stores in your browser. Local storage works the same
        way, but the data never travels with your requests. This page lists everything this site
        stores in your browser, who sets it and for how long.
      </p>

      <h2>What this site stores</h2>
      <div className="pl-table-wrap" tabIndex={0} role="region" aria-label="What this site stores">
        <table className="pl-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Set by</th>
              <th>Purpose</th>
              <th>Lifetime</th>
              <th>Type</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.name}>
                <td>
                  <code>{storageKeyLabel(r.name)}</code>
                </td>
                <td>{r.who}</td>
                <td>{r.purpose}</td>
                <td>{r.life}</td>
                <td>{r.kind}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Robot check</h2>
      <p>
        Where it is switched on, the sign-up, sign-in and password forms load Cloudflare Turnstile,
        which checks that a person, not a program, is using them, and sets no tracking cookie.
      </p>

      <h2>Necessary cookies and storage</h2>
      <p>
        The entries marked Necessary are needed for the site to work, to keep you signed in and to
        remember your choices. They are set without asking, as § 25 (2) TDDDG allows, and are not
        used to follow you. Legal basis: Art. 6 (1) (f) GDPR.
      </p>
      {asks ? <WithConsent /> : null}

      <h2>Contact</h2>
      <p>
        Questions about cookies: <SupportEmail />
      </p>

      <p>
        See also: <a href="/privacy">Privacy policy</a> | <a href="/impressum">Imprint</a>
      </p>
    </LegalPage>
  );
}

// What is stored and counted only after "Accept all", and how to change that choice.
function WithConsent() {
  return (
    <>
      <p>
        The one entry marked &ldquo;Only with &lsquo;Accept all&rsquo;&rdquo;, the code of the
        person who recommended this site to you, is not necessary, so it is stored only after you
        choose &ldquo;Accept all&rdquo; (§ 25 (1) TDDDG, Art. 6 (1) (a) GDPR). Until then it stays
        in memory while the page is open.
      </p>

      <h2>Statistics, only with your consent</h2>
      <p>
        Our host, Lovable, puts a statistics script on every page. Only after you choose
        &ldquo;Accept all&rdquo; does it send Lovable the pages you view, how long you stay, how
        fast pages load, errors the site runs into and which buttons and links you tap, never what
        you type. Before anything is sent, a small script on this site removes codes, names and
        links from every address in it, so a report shows only which kind of page you were on.
        Lovable&rsquo;s script stores nothing in your browser. Until you accept, a small script on
        every page stops all of this from being sent.
      </p>
      <p>
        There is never a screen recording of your visit, not even after &ldquo;Accept all&rdquo;:
        the same small script blocks it every time. Legal basis: Art. 6 (1) (a) GDPR and § 25 (1)
        TDDDG. What the statistics record is described in the <a href="/privacy">privacy policy</a>,
        section 5.
      </p>

      <h2>Changing your choice</h2>
      <p>
        You can change or withdraw your choice at any time.{" "}
        <button type="button" className="pl-linkbtn" onClick={openConsentSettings}>
          Open cookie settings
        </button>
        . Choosing &ldquo;Just the essentials&rdquo; stops the statistics at once, without reloading
        the page. You can also delete cookies in your browser&rsquo;s settings; the help pages of
        your browser explain how.
      </p>
    </>
  );
}
