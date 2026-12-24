import { Link } from "@tanstack/react-router";
import { siteOf } from "@/extensions/registry";
import { useDemo } from "@/state/demo";
import { HeartMark } from "./icons";

// The Together Test's page is a route of a part Cherry Seed does not have, so that copy's typed route
// list does not know the address. The link is typed as the start page, which both builds accept; the
// address it leads to is still /together. Cherry Seed has no such page, so it has no such button:
// the button stands only where a second site serves /together.
const TOGETHER = "/together" as unknown as "/";

/** The page for an address that does not exist. Pages that must look exactly like it (the admin page, for everyone else) show it too. */
export function NotFoundPage() {
  // Sign in is offered only once it is known that nobody is signed in: a member who mistypes an
  // address keeps the way back and is never asked to sign in again
  const { me, ready } = useDemo();
  return (
    <main id="main" className="pl-notfound">
      {/* togethertest.org marks the document (data-site) before the first paint and shows only the
          test's own words there: no Cherishly logo, no sign-in */}
      <div className="pl-site-app">
        <HeartMark lit={false} size={64} />
        <h1>There is nothing at this address.</h1>
        <p>The page you asked for does not exist, or it moved.</p>
        <div className="pl-row">
          <Link to="/" className="pl-btn pl-btn-ink">
            Back to the start
          </Link>
          {ready && !me && (
            <Link to="/signin" className="pl-btn pl-btn-ghost">
              Sign in
            </Link>
          )}
        </div>
      </div>
      <div className="pl-site-own">
        <h1>This page does not exist.</h1>
        <p>The address may be misspelled, or the page moved.</p>
        {siteOf("/together") && (
          <div className="pl-row">
            <Link to={TOGETHER} className="pl-btn pl-btn-primary">
              Take the Together Test
            </Link>
          </div>
        )}
      </div>
    </main>
  );
}
