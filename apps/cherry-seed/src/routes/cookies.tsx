import { appName } from "@/config/settings";
import { storageKeyLabel } from "@/lib/storage-key-label";
import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/LegalPage";
import { openConsentSettings } from "@/lib/consent";
import { LEGAL_UPDATED, OPERATOR as O } from "@/lib/legal";

export const Route = createFileRoute("/cookies")({
  head: () => ({ meta: [{ title: `Cookie policy | ${appName()}` }] }),
  component: Cookies,
});

// Lifetimes of the host's cookies were measured on teachitonce.com, which runs on the same host.
// Re-measure them on this site after it is published.
const ROWS = [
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
    name: "cherishly-light-draft",
    who: "This site (local storage, not a cookie)",
    purpose: "Keeps the profile you are writing, so a reload does not lose it",
    life: "Until the profile is on, or you clear your browser data",
    kind: "Necessary",
  },
  {
    name: "cherishly-together-hidden",
    who: "This site (local storage, not a cookie)",
    purpose:
      "Keeps the answers of lines you hid on a Together Test result, so you can show them again. Never sent",
    life: "Until you clear your browser data",
    kind: "Necessary",
  },
  {
    name: "cherishly-together-keep",
    who: "This site (local storage, not a cookie)",
    purpose:
      "Holds a Together Test result you chose to keep while signed out, until you are signed in and save it. Never sent before you save it",
    life: "Until you save or replace it, or clear your browser data",
    kind: "Necessary",
  },
  {
    name: "session-id",
    who: "Lovable (our host)",
    purpose:
      "Visitor statistics, if they run: groups your page views into one visit. Set only after Accept all",
    life: "30 minutes",
    kind: "Only with your consent",
  },
];

export function Cookies() {
  return (
    <LegalPage title="Cookie policy" updated={LEGAL_UPDATED}>
      <p>
        Cookies are small text files a website stores in your browser. Local storage works the same
        way, but the data never travels with your requests. This page lists everything this site
        stores in your browser, who sets it and for how long.
      </p>

      <h2>What this site stores</h2>
      <div className="pl-table-wrap">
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
            {ROWS.map((r) => (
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
        The first five entries are needed for the site to work, to keep you signed in and to
        remember your choices. They are set without asking, as § 25 (2) TDDDG allows, and are not
        used to follow you. Legal basis: Art. 6 (1) (f) GDPR.
      </p>

      <h2>Statistics, only with your consent</h2>
      <p>
        The session-id cookie belongs to our host&rsquo;s visitor statistics. It is set only after
        you choose &ldquo;Accept all&rdquo;, and only if those statistics run on this site: when we
        last checked, they did not load and the cookie was not set, even after &ldquo;Accept
        all&rdquo;. Until you accept, a small script on every page holds any statistics back. Legal
        basis: Art. 6 (1) (a) GDPR and § 25 (1) TDDDG. What the statistics record is described in
        the <a href="/privacy">privacy policy</a>, section 5.
      </p>

      <h2>Changing your choice</h2>
      <p>
        You can change or withdraw your choice at any time.{" "}
        <button type="button" className="pl-linkbtn" onClick={openConsentSettings}>
          Open cookie settings
        </button>
        . Choosing &ldquo;Just the essentials&rdquo; deletes the statistics cookie at once. You can
        also delete cookies in your browser&rsquo;s settings; the help pages of your browser explain
        how.
      </p>

      <h2>Contact</h2>
      <p>
        Questions about cookies: <a href={`mailto:${O.email}`}>{O.email}</a>
      </p>

      <p>
        See also: <a href="/privacy">Privacy policy</a> | <a href="/impressum">Imprint</a>
      </p>
    </LegalPage>
  );
}
