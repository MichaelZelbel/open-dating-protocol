import type { SupabaseClient } from "@supabase/supabase-js";
import type { LinkProps } from "@tanstack/react-router";
import type { ComponentType, ReactNode } from "react";
import type { Rpc } from "@/lib/cherishly/rpc";
import type { Tool } from "@/protocol/mcp";
import type { Household } from "@/protocol/types";

/**
 * Where a request goes instead of being served: an absolute address. `permanent` asks browsers and
 * search engines to remember it (an old address); otherwise the forward may change later.
 */
export type Forward = { to: string; permanent: boolean };

/** A link the extension adds to the main navigation, in the menu and in the bar. */
export type NavLink = {
  to: NonNullable<LinkProps["to"]>;
  label: string;
  /** shown in the menu, before "The protocol" */
  inMenu?: boolean;
  /** shown in the bar while signed out */
  inBarSignedOut?: boolean;
  /**
   * stands in for "Create your profile" while signed out (the bar, the tab bar and the big buttons
   * of the front page), for a build whose profiles are by invitation
   */
  replacesCreateProfile?: boolean;
  /** the short word under the icon of the tab bar, when it replaces "Create your profile" */
  tab?: string;
  /**
   * Where a visitor known not to be signed in goes instead of `to`: another address of the site
   * (the Together Test on togethertest.org). `when` says whether it applies on this address.
   * `Link` draws the link (it may add what the other address needs), `href` is the address now.
   */
  away?: {
    when: () => boolean;
    href: () => string;
    Link: ComponentType<{ className?: string; children: ReactNode }>;
  };
};

/** What the sign-in page says beside its form: a heading and a few short lines. */
/** Which tab of the sign-in page is open: "signin" (I have an account) or "signup" (I am new here). */
export type SignInMode = "signin" | "signup";

export type SignInNotes = {
  title: string;
  lines: string[];
  /**
   * The form starts with the emailed code instead of the password: for people who signed up without
   * a password (a Together Test result saved on togethertest.org), so the first thing they see is a
   * way in that works. "Sign in with a password instead" stays. (Since 0.8.6 the form opens on the
   * code for everyone, so this no longer changes anything.)
   */
  withCode?: boolean;
};

/** Where the app offers "Create your profile" to an account that has none. */
export type NoProfilePlace = "browse-empty" | "sample-meet" | "me-link";

/** `page`: the gate is the whole page, so what it shows instead brings the page's main area with it. */
export type ProfileGateProps = { children: ReactNode; page?: boolean };

/** What a part's `noProfile` receives: the open app's own words as children, or a link to build for the header. */
export type NoProfileProps = {
  where: NoProfilePlace;
  /** the open app's words and button for this place, for an account that may create a profile */
  children: ReactNode;
  /** the account already has a profile: the children are shown as they are */
  hasProfile?: boolean;
  /** only for `me-link`: draws the account link in the header with this label and target */
  meLink?: (o: { label: string; to: string }) => ReactNode;
  /** only for `sample-meet`: where to come back to after signing in */
  next?: string;
};

export type AssistantTool = {
  tool: Tool;
  /** runs for a personal assistant address; the demo door never gets here */
  run: (rpc: Rpc, key: string, args: Record<string, unknown>) => Promise<unknown>;
};

/** One row of the cookie policy: something the site keeps in the visitor's browser. */
export type StoredEntry = {
  name: string;
  who: string;
  purpose: string;
  life: string;
  kind: string;
};

/**
 * What a part that is not in every build adds to the shared app. A file named
 * `src/closed/<part>/<name>.extension.ts(x)` default-exports one; every field is optional, and
 * the app works the same with none (see registry.ts).
 */
export type Extension = {
  nav?: NavLink[];
  /** entries of the account menu, after the main links and before "The protocol"; each decides itself whether to show (the admin entry shows only for an administrator) */
  menuItems?: ComponentType<{ close: () => void }>[];
  /** links in the footer, after Terms */
  footerLinks?: NavLink[];
  /** pages that load nothing about the visitor, so the bar offers Sign in at once */
  quietPath?: (pathname: string) => boolean;
  /** sections of the front page, between "Every kind of together" and the steps */
  frontSections?: ComponentType[];
  /** sections of the front page, just before the final call */
  frontClosingSections?: ComponentType[];
  /** sections of the account page */
  accountSections?: ComponentType[];
  /** what this part keeps in the visitor's browser, for the cookie policy; an entry with a name the app has too replaces the app's */
  stored?: StoredEntry[];
  /** more ways to sign in, shown with "Continue with Google or Discord" on the sign-in page; `next` is where to go after */
  signInButtons?: ComponentType<{ next: string }>[];
  /**
   * Choices at the top of "Where is your account?" on /open-dating, before the known homes: each draws
   * itself or nothing. `go` leaves for the connect step for a home or an account's permanent id.
   */
  connectChoices?: ComponentType<{ go: (to: { known: string }) => void; busy: boolean }>[];
  /**
   * What the sign-in page says beside its form in place of its own "Before you start", for the page
   * the person goes on to afterwards (`next`, a path on this site, if any) and the tab they are on
   * (`mode`: "signup" is the "I am new here" tab), or null to leave it. The first part that answers
   * is used.
   */
  signInNotes?: (
    next: string | undefined,
    mode: SignInMode,
    /** whether Cherishly is open (null until the database has answered); see `useOpening` */
    open?: boolean | null,
  ) => SignInNotes | null;
  /**
   * Whether the service is open for everyone yet, as a hook: null until it is known (a page then
   * reads as it does while not open), for the shared pages whose words change on opening day. The
   * first part that has one is used; without one the answer is always null.
   */
  useOpening?: () => boolean | null;
  /**
   * What Browse says in its header, in place of its own two sentences for a visitor who is signed
   * out or signed in without a profile, for a build whose profiles are by invitation. The first
   * part that has one is used; the page keeps its own words for everyone else.
   */
  browseIntro?: ComponentType<{ signedIn: boolean }>;
  /**
   * Wraps each place that offers "Create your profile" to a signed-in account without a profile
   * (Browse's empty list of real people, a sample's "To meet real people" box, the account link in
   * the header), for a build whose profiles are by invitation: it shows the children for an
   * account that may create one and its own words for any other. The first part that has one is used.
   */
  noProfile?: ComponentType<NoProfileProps>;
  /** extra marks on a profile page */
  profileBadges?: ComponentType<{ household: Household }>[];
  /** called after the app saved or reported something; never awaited, its failure is ignored */
  afterSave?: () => unknown;
  /** the same for the assistant door, which waits for it a short time */
  afterSaveForKey?: (client: SupabaseClient, key: string) => Promise<unknown>;
  assistantTools?: AssistantTool[];
  /** components drawn once on every page, beside the page itself, that show nothing (they listen for something) */
  everywhere?: ComponentType[];
  /** more answers recorded on every account made with the regular sign-up form; a form's own `extraData` wins */
  signUpData?: () => Record<string, string>;
  /** wraps the page that creates a profile: it may show something else instead of its children */
  profileGate?: ComponentType<ProfileGateProps>;
  /** extra keys of the assistant's whoami answer */
  whoamiExtras?: (rpc: Rpc, key: string) => Promise<Record<string, unknown>>;
  /**
   * A second site this build serves on its own address (the Together Test on togethertest.org): on
   * its pages, opened on that address, its own bar and footer stand in for the app's. On those pages
   * the server draws both, and `script`, run in the head before the first paint, marks the document
   * (`data-site`) so only the right one shows.
   */
  site?: {
    paths: (pathname: string) => boolean;
    script: string;
    Header: ComponentType;
    Footer: ComponentType;
    /**
     * The site's own host (togethertest.org), where its pages are shown at shorter paths. `pageOf`
     * gives the app's page for a path typed there (null: the page of that same path); `addressOf`
     * gives what is shown there for one of the app's pages: a path, or a whole address on another
     * host (null: its own path). The router reads and writes every address on that host through
     * them (src/router.tsx), so each must lead back to the other. `name` is the site's own name, the
     * tab title there of a page that names none (the not-found page).
     */
    address?: {
      host: string;
      name: string;
      pageOf: (pathname: string) => string | null;
      addressOf: (pathname: string) => string | null;
    };
  };
  /**
   * An address this part sends elsewhere, or null to serve it. Runs on the server for every request
   * and in the browser before every page change, so it must be quick and must not throw.
   */
  forward?: (url: URL) => Forward | null;
  /**
   * An assistant door of its own for a second address (the Together Test's AI door): `host` is the
   * address as typed (see addressAsTyped), and `handle` answers every request to /mcp there and to
   * /together/mcp everywhere.
   */
  ownDoor?: { host: string; handle: (request: Request) => Promise<Response> };
};
