import { appName } from "@/config/settings";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  CONSENT_EVENT,
  CONSENT_KEY,
  openConsentSettings,
  readConsent,
  saveConsent,
  type Consent,
} from "@/lib/consent";
import { NoProfile } from "@/extensions/slots";
import { signOut } from "@/lib/cherishly/api";
import {
  createProfileReplacement,
  footerLinks,
  isQuietPath,
  menuItems,
  navLinks,
  siteOf,
} from "@/extensions/registry";
import { householdOfPerson, profileOf } from "@/protocol/ops";
import { useDemo, useFinishSignUp, type Me } from "@/state/demo";
import type { State } from "@/protocol/types";
import { HeartMark, MenuIcon, TabIcon } from "./icons";
import { bringingAccount } from "@/lib/open-dating/account-return";
import { countsVisits } from "./counts-visits";
import { AllowAgainNotice } from "./OwnAccount";
import { ToastLine } from "./ToastLine";

// Likes on the viewer's household that wait for its answer.
export function unansweredCount(state: State | null, personId: string | undefined): number {
  const h = state ? householdOfPerson(state, personId) : null;
  if (!state || !h) return 0;
  return state.likes.filter((k) => k.status === "waiting" && k.to_household_id === h.id).length;
}

const NAV = [
  { to: "/browse", label: "Browse", tab: "Browse", icon: "browse" },
  { to: "/profile/new", label: "Create your profile", tab: "Profile", icon: "listing" },
  { to: "/likes", label: "Likes", tab: "Likes", icon: "likes" },
  { to: "/chats", label: "Chats", tab: "Chats", icon: "chats" },
  { to: "/account", label: "Account", tab: "Account", icon: "home" },
] as const;

// The signed-in person's account and its one profile, for the profile link.
function useMine() {
  const { state, me } = useDemo();
  const household = state && me ? householdOfPerson(state, me.person_id) : null;
  const profile = state && household ? profileOf(state, household.id) : null;
  return { household, hasProfile: Boolean(profile) };
}

// The profile's own picture, small and round, or the first letter of the first name.
export function MeAvatar({
  name,
  picture,
  size = 32,
}: {
  name: string;
  picture: string;
  size?: number;
}) {
  if (picture) {
    return (
      <img
        className="pl-me-pic"
        src={picture}
        width={size}
        height={size}
        alt=""
        decoding="async"
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      className="pl-me-pic pl-me-initial"
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.44) }}
    >
      {name.charAt(0).toUpperCase()}
    </span>
  );
}

function countFor(to: string, state: State | null, me: Me | null): number {
  if (to === "/likes") return unansweredCount(state, me?.person_id);
  if (to === "/chats") return me?.unread ?? 0;
  return 0;
}

const COUNT_WORD: Record<string, string> = { "/likes": "unanswered", "/chats": "unread" };

export function Wordmark() {
  return (
    <Link to="/" className="pl-wordmark" aria-label={`${appName()}, home`}>
      <HeartMark size={32} />
      <span>{appName()}</span>
    </Link>
  );
}

function NavCount({ to }: { to: string }) {
  const { state, me } = useDemo();
  const n = countFor(to, state, me);
  if (n === 0) return null;
  return (
    <span className="pl-count" aria-label={`${n} ${COUNT_WORD[to] ?? ""}`}>
      {n}
    </span>
  );
}

function AppMenu() {
  const { me, ready, reload, notify } = useDemo();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = () =>
    Array.from(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  // opened: focus goes to the first item, as in any menu
  useEffect(() => {
    if (open) items()[0]?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div className="pl-menu" ref={box}>
      <button
        type="button"
        ref={trigger}
        className="pl-icon-btn"
        aria-label="Menu"
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((o) => !o)}
      >
        <MenuIcon />
      </button>
      {open ? (
        <div
          className="pl-menu-pop"
          role="menu"
          onKeyDown={(e) => {
            const all = items();
            const at = all.indexOf(document.activeElement as HTMLElement);
            const go = (to: number) => {
              e.preventDefault();
              all[(to + all.length) % all.length]?.focus();
            };
            if (e.key === "ArrowDown") go(at + 1);
            else if (e.key === "ArrowUp") go(at < 0 ? -1 : at - 1);
            else if (e.key === "Home") go(0);
            else if (e.key === "End") go(-1);
            else if (e.key === "Tab") setOpen(false);
          }}
        >
          {me ? (
            <>
              <p>Signed in as {me.name}</p>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  void navigate({ to: "/account" });
                }}
              >
                Your account
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  void signOut().then(async () => {
                    await reload();
                    notify("Signed out. See you soon.");
                    void navigate({ to: "/" });
                  });
                }}
              >
                Sign out
              </button>
            </>
          ) : (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                void navigate({ to: "/signin" });
              }}
            >
              Sign in
            </button>
          )}
          {navLinks()
            .filter((n) => n.inMenu)
            .map((n) => (
              <button
                key={n.to}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  // a visitor known not to be signed in goes to the other address of the site
                  if (!me && ready && n.away?.when()) window.location.assign(n.away.href());
                  else void navigate({ to: n.to });
                }}
              >
                {n.label}
              </button>
            ))}
          {menuItems().map((Item, i) => (
            <Item key={i} close={() => setOpen(false)} />
          ))}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              void navigate({ to: "/protocol" });
            }}
          >
            The protocol
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              openConsentSettings();
            }}
          >
            Cookie settings
          </button>
        </div>
      ) : null}
    </div>
  );
}

// Who is signed in, as the way to their profile: the small picture, the first name, and
// "My profile" (or "Create your profile" before there is one). Signed out: Sign in.
function MeLink() {
  const { me, ready } = useDemo();
  const { household, hasProfile } = useMine();
  // Some pages (the Together Test) load nothing about the visitor, so "ready" never comes there: offer
  // Sign in at once, so someone who has finished the test can make a profile.
  const quiet = useRouterState({ select: (s) => isQuietPath(s.location.pathname) });
  const bringing = useRouterState({
    select: (s) => bringingAccount(s.location.pathname, s.location.search),
  });
  if (!ready && !quiet) return <span className="pl-account-slot" aria-hidden="true" />;
  if (!me) {
    return (
      <Link to="/signin" className="pl-btn pl-btn-ghost pl-btn-sm">
        Sign in
      </Link>
    );
  }
  const draw = ({ label, to }: { label: string; to: string }) => (
    <Link
      to={to}
      className="pl-me"
      activeProps={{ "aria-current": "page" }}
      aria-label={`${label}, signed in as ${me.name}`}
    >
      <MeAvatar name={me.name} picture={household?.picture ?? ""} />
      <span className="pl-me-text" aria-hidden="true">
        <span className="pl-me-name">{me.name}</span>
        <span className="pl-me-label">{label}</span>
      </span>
    </Link>
  );
  if (hasProfile) return draw({ label: "My profile", to: "/profile" });
  // Somebody bringing an account has not come to make a profile: only who they are is shown.
  if (bringing)
    return (
      <span className="pl-me" aria-label={`Signed in as ${me.name}`}>
        <MeAvatar name={me.name} picture={household?.picture ?? ""} />
        <span className="pl-me-text" aria-hidden="true">
          <span className="pl-me-name">{me.name}</span>
        </span>
      </span>
    );
  return (
    <NoProfile where="me-link" meLink={draw}>
      {draw({ label: "Create your profile", to: "/profile/new" })}
    </NoProfile>
  );
}

// Signed in, the profile and the account sit on the right (the profile link, and "Your account" in
// the menu); signed out, the main links offer to create a profile and whatever the extensions add.
export function Header() {
  const { me, ready } = useDemo();
  const bringing = useRouterState({
    select: (s) => bringingAccount(s.location.pathname, s.location.search),
  });
  const links = NAV.filter((n) =>
    me ? n.to !== "/profile/new" && n.to !== "/account" : n.to === "/profile/new" && !bringing,
  ).map((n) => {
    const join = !me && n.to === "/profile/new" ? createProfileReplacement() : undefined;
    return {
      to: join?.to ?? n.to,
      label: join?.label ?? n.label,
      primary: n.to === "/profile/new",
    };
  });
  return (
    <header className="pl-bar">
      <div className="pl-bar-in">
        <Wordmark />
        <nav className="pl-nav" aria-label="Main">
          {links.map((n) => (
            <Link
              key={n.to}
              to={n.to}
              activeProps={{ "aria-current": "page" }}
              className={n.primary ? "pl-nav-listing" : undefined}
            >
              {n.label}
              <NavCount to={n.to} />
            </Link>
          ))}
          {!me
            ? navLinks()
                .filter((n) => n.inBarSignedOut)
                .map((n) =>
                  ready && n.away?.when() ? (
                    <n.away.Link key={n.to}>{n.label}</n.away.Link>
                  ) : (
                    <Link key={n.to} to={n.to} activeProps={{ "aria-current": "page" }}>
                      {n.label}
                    </Link>
                  ),
                )
            : null}
        </nav>
        <div className="pl-bar-actions">
          <MeLink />
          <AppMenu />
        </div>
      </div>
    </header>
  );
}

// The bar is fixed to the bottom of the screen and opaque, so scrolled content passes under it. Its
// labels and its count are drawn by CSS from data attributes (the link carries the accessible name),
// so they are never mistaken for page text that collides with the content scrolling beneath.
export function TabBar() {
  const { state, me } = useDemo();
  const { household, hasProfile } = useMine();
  return (
    <nav className="pl-tabs" aria-label="Main" data-anonymous={!me}>
      {NAV.filter((n) => me || n.to !== "/browse").map((n) => {
        const count = countFor(n.to, state, me);
        const what = COUNT_WORD[n.to] ?? "";
        const profileTab = n.to === "/profile/new";
        const join = profileTab && !me ? createProfileReplacement() : undefined;
        const to = join?.to ?? (profileTab && hasProfile ? "/profile" : n.to);
        const label = join?.label ?? (profileTab && hasProfile ? "My profile" : n.label);
        return (
          <Link
            key={n.to}
            to={to}
            aria-label={count ? `${label}, ${count} ${what}` : label}
            activeProps={{ "aria-current": "page" }}
          >
            {profileTab && me ? (
              <MeAvatar name={me.name} picture={household?.picture ?? ""} size={24} />
            ) : (
              <TabIcon name={n.icon} />
            )}
            <span className="pl-tab-label" data-label={join?.tab ?? n.tab} aria-hidden="true" />
            {count ? <span className="pl-count" data-n={count} aria-hidden="true" /> : null}
          </Link>
        );
      })}
    </nav>
  );
}

export function Footer() {
  return (
    <footer className="pl-foot">
      <div className="pl-foot-in">
        <div className="pl-foot-text">
          <p className="pl-foot-brand">
            <HeartMark size={24} /> <span>{appName()}</span>
          </p>
          <p>A place to find your kind of together. Adults only (18+).</p>
        </div>
        <nav aria-label="Legal and more">
          <Link to="/protocol">Protocol</Link>
          <Link to="/impressum">Imprint</Link>
          <Link to="/privacy">Privacy</Link>
          <Link to="/cookies">Cookies</Link>
          <Link to="/terms">Terms</Link>
          {footerLinks().map((n) => (
            <Link key={n.to} to={n.to}>
              {n.label}
            </Link>
          ))}
          <button type="button" className="pl-linkbtn" onClick={openConsentSettings}>
            Cookie settings
          </button>
        </nav>
      </div>
    </footer>
  );
}

// Two equal choices, and nothing optional runs before one is made.
export function ConsentBanner() {
  const [open, setOpen] = useState(false);
  const firstChoice = useRef<HTMLButtonElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);
  const reopenRequested = useRef(false);
  useEffect(() => {
    if (!readConsent()) setOpen(true);
    const reopen = () => {
      if (firstChoice.current) {
        firstChoice.current.focus({ preventScroll: true });
      } else {
        reopenRequested.current = true;
        setOpen(true);
      }
    };
    // a choice made in another tab of this site closes the banner here too
    const synced = (e: StorageEvent) => {
      if (e.key === CONSENT_KEY) setOpen(!readConsent());
    };
    window.addEventListener(CONSENT_EVENT, reopen);
    window.addEventListener("storage", synced);
    return () => {
      window.removeEventListener(CONSENT_EVENT, reopen);
      window.removeEventListener("storage", synced);
    };
  }, []);
  useEffect(() => {
    if (!open || !reopenRequested.current) return;
    reopenRequested.current = false;
    firstChoice.current?.focus({ preventScroll: true });
  }, [open]);
  // the banner is fixed to the bottom: tell the page how tall it is, so the end of the page stays reachable
  useEffect(() => {
    const el = bannerRef.current;
    const root = document.documentElement;
    if (!open || !el) return;
    const measure = () => {
      // the banner's height plus the gap beneath it, so the page ends just above it
      root.style.setProperty(
        "--consent-h",
        `${Math.ceil(el.getBoundingClientRect().height) + 24}px`,
      );
    };
    measure();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      root.style.removeProperty("--consent-h");
    };
  }, [open]);
  if (!open) return null;
  const choose = (c: Consent) => {
    saveConsent(c);
    setOpen(false);
  };
  const asks = countsVisits();
  return (
    <div
      ref={bannerRef}
      className="pl-consent"
      role="dialog"
      aria-live="polite"
      aria-label="Cookie choice"
    >
      <div className="pl-consent-text">
        {asks ? (
          <p>
            A few cookies keep this site running. With &ldquo;Accept all&rdquo; we also count your
            visits and remember whose link brought you here. Nothing is sold.{" "}
            <a href="/cookies">Details</a>
          </p>
        ) : (
          <p>
            This site uses only the cookies it needs to work. <a href="/cookies">Details</a>
          </p>
        )}
      </div>
      <div className="pl-consent-actions">
        <button
          ref={firstChoice}
          type="button"
          className="pl-btn pl-btn-quiet"
          onClick={() => choose("essential")}
        >
          {asks ? "Just the essentials" : "OK"}
        </button>
        {asks ? (
          <button type="button" className="pl-btn pl-btn-quiet" onClick={() => choose("all")}>
            Accept all
          </button>
        ) : null}
      </div>
    </div>
  );
}

const TAB_ROUTES = [
  "/browse",
  "/likes",
  "/chats",
  "/account",
  "/profile",
  "/protocol",
  "/signin",
  "/join",
];

export function Shell({ children }: { children: ReactNode }) {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const { me } = useDemo();
  useFinishSignUp();
  const tabs =
    Boolean(me) && (path === "/" || TAB_ROUTES.some((p) => path === p || path.startsWith(`${p}/`)));
  // a second site's pages carry both bars; the document's mark shows one (Extension.site)
  const site = siteOf(path);
  return (
    <div
      className="pl-app"
      data-tabs={tabs ? "true" : "false"}
      data-front={path === "/" && !me ? "true" : "false"}
    >
      <a href="#main" className="pl-skip">
        Skip to content
      </a>
      {site ? (
        <>
          <div className="pl-site-app">
            <Header />
          </div>
          <div className="pl-site-own">
            <site.Header />
          </div>
        </>
      ) : (
        <Header />
      )}
      <ToastLine />
      <ConsentBanner />
      <AllowAgainNotice />
      {children}
      {site ? (
        <>
          <div className="pl-site-app">
            <Footer />
          </div>
          <div className="pl-site-own">
            <site.Footer />
          </div>
        </>
      ) : (
        <Footer />
      )}
      {tabs ? <TabBar /> : null}
    </div>
  );
}
