import { appName } from "@/config/settings";
import { plainText } from "@/lib/plain";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { applyAction, type Action } from "@/protocol/actions";
import { createBrowseState } from "@/protocol/demo-data";
import { settle } from "@/protocol/ops";
import { ProtocolError } from "@/protocol/rules";
import { MemoryStore } from "@/protocol/store";
import type { State } from "@/protocol/types";
import {
  finishWizard,
  invalidateSpaceIndex,
  loadBrowse,
  pendingInvite,
  runAction,
  type FinishInput,
  type Me,
} from "@/lib/cherishly/api";
import { db, storedLogin } from "@/lib/cherishly/client";
import { clearLocalLeftovers, noteAccount } from "@/lib/cherishly/local-leftovers";
import { followLogin } from "@/lib/cherishly/login-change";
import { syncPortableFromState } from "@/lib/open-dating/bridge";
import { copyChatsSoon, keepChatCopies } from "@/lib/open-dating/chat-copies";
import { bringInMyChats, useChatLook } from "@/lib/open-dating/chat-import";
import { isQuietPath } from "@/extensions/registry";
import { ToastContext, type Toast } from "./toast";

export type { Me } from "@/lib/cherishly/api";

/** How soon the chats of an account that waits for this are asked for again, when that failed. */
const READ_AGAIN_MS = 10_000;

type RunResult = { ok: true } | { ok: false; error: string };
type FinishResult =
  | { ok: true; household_id: string; listing_id: string }
  | { ok: false; error: string; code: string };

type AppState = {
  // null on the server and until the browse has loaded: nothing is read during render
  state: State | null;
  now: Date;
  /** the signed-in person, or null; `ready` says whether we know yet */
  me: Me | null;
  ready: boolean;
  /** true once the owner's Space record has been checked, so the editor may accept changes */
  profileCurrent: boolean;
  error: string | null;
  run: (action: Action) => RunResult;
  /** creates the profile, or saves the profile editor; says which account and profile it was */
  finish: (input: FinishInput) => Promise<FinishResult>;
  /** load everything again, for example after signing in or out */
  /** Loads again; the person as they are now. */
  reload: () => Promise<Me | null>;
  notify: (message: string) => void;
};

const AppContext = createContext<AppState | null>(null);

export function useDemo(): AppState {
  const d = useContext(AppContext);
  if (!d) throw new Error("useDemo outside DemoProvider");
  return d;
}

// Pages that need a person: once we know nobody is signed in, go to sign-in and come back after.
export function useRequireSignIn(): boolean {
  const { ready, me } = useDemo();
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.href });
  // Send a signed-out visitor to sign-in once. The address changes while that navigation runs, and
  // re-running on the new address (which is the sign-in page) looped until React gave up.
  const sent = useRef(false);
  useEffect(() => {
    if (!ready || me || sent.current || path.startsWith("/signin")) return;
    sent.current = true;
    void navigate({ to: "/signin", search: { next: path }, replace: true });
  }, [ready, me, navigate, path]);
  return ready && Boolean(me);
}

// Pages an unfinished account may read: the terms have to be readable before they are accepted.
const OPEN_TO_UNFINISHED = ["/welcome", "/terms", "/privacy", "/impressum", "/cookies"];

// Someone who signed in with a code and has not finished signing up goes to /welcome from any page.
// Called once by Shell, which wraps every route.
export function useFinishSignUp(): void {
  const { ready, me } = useDemo();
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.href });
  const unfinished = ready && me !== null && !me.finished;
  const open = OPEN_TO_UNFINISHED.includes(path.split(/[?#]/)[0] ?? "");
  useEffect(() => {
    if (!unfinished || open) return;
    void navigate({ to: "/welcome", search: { next: path }, replace: true });
  }, [unfinished, open, navigate, path]);
}

// The browse lives in the database (src/lib/cherishly). The browser keeps a copy of what this
// person may see, applies an action to it at once (so the screen answers instantly and mistakes are
// refused before anything is sent), sends the same action to the database, and then takes the
// database's browse as the truth.
export function DemoProvider({ children }: { children: ReactNode }) {
  const mirror = useRef<MemoryStore | null>(null);
  const meRef = useRef<Me | null>(null);
  const verifiedBoard = useRef(false);
  const inflight = useRef(0);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const pendingSpaceProjection = useRef(false);
  const lastJson = useRef("");
  // bumped to drop browse replies that raced a reload, an action or another account
  const epoch = useRef(0);
  // bumped only when the account changes: what was sent for the earlier one says nothing to the next
  const generation = useRef(0);
  const asked = useRef(false);

  const [state, setState] = useState<State | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [me, setMe] = useState<Me | null>(null);
  const [ready, setReady] = useState(false);
  const [profileCurrent, setProfileCurrent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);

  const publish = useCallback((next: State) => {
    const json = JSON.stringify(next);
    if (json === lastJson.current) return;
    lastJson.current = json;
    setState(next);
  }, []);

  const notify = useCallback((text: string) => setToast({ id: Date.now(), text }), []);

  const adoptMe = useCallback((next: Me | null) => {
    if (JSON.stringify(next) === JSON.stringify(meRef.current)) return;
    meRef.current = next;
    setMe(next);
  }, []);

  // The database's browse is the truth: put it in the local copy and on screen.
  const adopt = useCallback(
    (next: State) => {
      if (!mirror.current) mirror.current = new MemoryStore(() => createBrowseState(new Date()));
      mirror.current.save(next);
      publish(settle({ store: mirror.current }));
    },
    [publish],
  );

  const load = useCallback(
    async (force: boolean) => {
      if (!force && inflight.current > 0) return;
      const e = epoch.current;
      const res = await loadBrowse((early, person, profilesReady) => {
        if (e !== epoch.current || (!force && inflight.current > 0)) return;
        // On a routine refresh, keep the current board until the ordinary profiles are verified.
        if (!profilesReady && mirror.current && person?.person_id === meRef.current?.person_id)
          return;
        verifiedBoard.current = profilesReady;
        setProfileCurrent(profilesReady);
        adoptMe(person);
        setReady(true);
        setError(null);
        adopt(early);
      });
      // a reply that raced an action or a sign-in is dropped
      if (e !== epoch.current || (!force && inflight.current > 0)) return;
      if (!res.ok) {
        if (res.partial) {
          if (verifiedBoard.current && res.partial.me.person_id === meRef.current?.person_id)
            return;
          verifiedBoard.current = false;
          adoptMe(res.partial.me);
          adopt(res.partial.state);
          setReady(true);
          setProfileCurrent(false);
          setError(res.error);
          return;
        }
        if (verifiedBoard.current) return;
        // only a signed-in person has a profile to speak of: a visitor is told the app did not load
        // (the login is read from the browser's storage, which answers also without a network)
        setError(
          storedLogin()
            ? `${appName()} could not finish loading your profile. Reload to try again.`
            : `${appName()} could not load right now. Reload to try again.`,
        );
        return;
      }
      verifiedBoard.current = true;
      setProfileCurrent(true);
      adoptMe(res.me);
      setReady(true);
      setError(null);
      adopt(res.state);
    },
    [adopt, adoptMe],
  );

  const reload = useCallback(async () => {
    epoch.current += 1;
    lastJson.current = "";
    await load(true);
    // the profile may have been connected to its account just now
    if (meRef.current?.reading) bringInMyChats(true);
    return meRef.current;
  }, [load]);

  // The together pages promise that nothing is sent, so the browse is not loaded or kept in step
  // there. It loads once the visitor goes anywhere else.
  const path = useRouterState({ select: (s) => s.location.pathname });
  const quiet = isQuietPath(path);
  const quietRef = useRef(quiet);
  quietRef.current = quiet;
  const started = useRef(false);

  useEffect(() => {
    if (quiet || started.current) return;
    started.current = true;
    void load(true);
  }, [quiet, load]);

  // Signed out (here, in another tab, or by an expired session), or another account signed in:
  // the person, their likes and chats leave the screen at once, before anything is reloaded, so a
  // reload that fails or comes back empty cannot leave the earlier person showing. Replies on their
  // way for them are dropped.
  const forgetPerson = () => {
    epoch.current += 1;
    generation.current += 1;
    verifiedBoard.current = false;
    mirror.current = null;
    lastJson.current = "";
    // the next person is asked about a household invite, and no save of the last one is waiting
    asked.current = false;
    pendingSpaceProjection.current = false;
    adoptMe(null);
    setState(null);
    setProfileCurrent(false);
    setReady(false);
    setError(null);
  };

  useEffect(() => {
    // Signing in, out, or confirming an email in this tab or another one changes who looks.
    const follow = followLogin();
    const { data } = db().auth.onAuthStateChange((event, session) => {
      // a different login on this browser than the last one: nothing of the earlier one stays.
      // The login's own id is used, because the person's id changes when an invite is accepted.
      if (session?.user) void noteAccount(session.user.id);
      const { change, from } = follow(event, session);
      // signed out here, in another tab, or by an expired session: nothing of that account stays
      if (event === "SIGNED_OUT") void clearLocalLeftovers();
      // Signed out, or another login took this one's place (an email or Telegram link, a sign-in in
      // another tab), which Supabase reports as SIGNED_IN alone: the earlier person goes at once.
      const another = event === "SIGNED_OUT" || (change === "changed" && from !== null);
      if (another) forgetPerson();
      // The same login again (the tab came back into view, a refreshed token) changes nothing, so
      // an answer on its way, a failed like say, still reaches the screen.
      const fresh =
        another ||
        change === "changed" ||
        (event === "SIGNED_IN" && change === "first") ||
        event === "USER_UPDATED" ||
        event === "PASSWORD_RECOVERY";
      if (!fresh) return;
      if (quietRef.current) {
        // drop any reply that was on its way for the person before
        epoch.current += 1;
        started.current = false;
      } else window.setTimeout(() => void reload(), 0);
    });
    return () => data.subscription.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A partner who signed up through an invite link is asked, once signed in, whether to join that
  // household: the invite page says who invited them where, and joining is their own click.
  const navigate = useNavigate();
  useEffect(() => {
    if (!me || me.household_id || asked.current) return;
    asked.current = true;
    void pendingInvite().then((token) => {
      if (token && !window.location.pathname.startsWith("/join/"))
        void navigate({ to: "/join/$token", params: { token } });
    });
  }, [me, navigate]);

  // Keep in step with the database while the tab is visible, so what the assistant or a partner
  // does shows up here.
  useEffect(() => {
    let n = 0;
    const tick = window.setInterval(() => {
      n += 1;
      // scripted replies of example profiles arrive on a clock: settle them locally every second
      if (mirror.current) publish(settle({ store: mirror.current }));
      if (n % 30 === 0) setNow(new Date());
      if (n % 5 === 0 && document.visibilityState === "visible" && !quietRef.current)
        void load(false);
    }, 1000);
    const onVisible = () => {
      if (document.visibilityState === "visible" && !quietRef.current) void load(false);
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load, publish]);

  // Chats a member had in other apps are read from here, and someone whose account this app does not
  // manage writes their own chat copies.
  const signedInAs = me?.person_id;
  useEffect(() => {
    if (!signedInAs || quiet) return undefined;
    bringInMyChats(true);
    return keepChatCopies();
  }, [signedInAs, quiet]);

  // Someone who came with an account of their own is shown to nobody, and sees nobody, until these
  // chats were read once. So it is asked for at once when their profile is made or connected, again
  // until it worked, and Browse is loaded as soon as it did.
  const waiting = Boolean(me?.reading) && !quiet;
  useEffect(() => {
    if (!waiting) return undefined;
    bringInMyChats(true);
    const again = window.setInterval(() => {
      if (document.visibilityState === "visible") bringInMyChats(true);
    }, READ_AGAIN_MS);
    return () => {
      window.clearInterval(again);
      // the server reads the accounts it keeps for those they may have blocked, or been blocked by
      if (meRef.current && !meRef.current.reading) copyChatsSoon();
    };
  }, [waiting, signedInAs]);
  const look = useChatLook();
  useEffect(() => {
    if (meRef.current?.reading && look.end === "read" && !quietRef.current) void load(false);
  }, [look.times, look.end, load]);

  const send = useCallback(
    (action: Action, snapshot: State) => {
      inflight.current += 1;
      const g = generation.current;
      // the count goes down exactly once per action, also when something below throws
      let counted = true;
      const done = () => {
        if (!counted) return;
        counted = false;
        inflight.current -= 1;
      };
      const step = async () => {
        // Another account signed in while this action waited: it was meant for the account
        // before, and the session now is the new one's, so it is never sent.
        if (g !== generation.current) return done();
        const profileAction = [
          "createListing",
          "editListing",
          "removeListing",
          "turnBackOn",
          "updateProfile",
          "updatePartner",
        ].includes(action.type);
        if (profileAction && pendingSpaceProjection.current) {
          invalidateSpaceIndex();
          const reconciled = await loadBrowse();
          done();
          // another account signed in meanwhile: this answer is about the one before
          if (g !== generation.current) return;
          if (reconciled.ok) {
            pendingSpaceProjection.current = false;
            adoptMe(reconciled.me);
            adopt(reconciled.state);
            notify("Your profile is current. Please make that change again.");
          } else
            notify(
              `Your profile is saved, but ${appName()} could not catch up. Try again shortly.`,
            );
          return;
        }
        if (profileAction) {
          try {
            if (!meRef.current) throw new Error("Sign in first");
            await syncPortableFromState(meRef.current, snapshot);
          } catch (error) {
            done();
            if (g !== generation.current) return;
            notify(error instanceof Error ? error.message : "Could not save your profile");
            await load(true);
            return;
          }
          // the account may have changed while the profile was written to its Space
          if (g !== generation.current) return done();
        }
        const res = await runAction(action);
        done();
        // Only another account makes the answer moot. The same login seen again (the tab came back
        // into view) or a reload in between does not: a failed like or save still says so.
        if (g !== generation.current) return;
        if (!res.ok) {
          notify(
            profileAction
              ? `Your profile was saved, but ${appName()} could not update Browse yet. We are retrying.`
              : res.code === "network"
                ? "Could not reach the server. Your last change may not have been saved."
                : res.error,
          );
          if (profileAction) {
            pendingSpaceProjection.current = true;
            invalidateSpaceIndex();
          }
          if (res.code === "not_signed_in") {
            void reload();
            return;
          }
        }
        if (inflight.current === 0) {
          await load(true);
          if (profileAction && !res.ok) {
            const reconciled = await loadBrowse();
            if (reconciled.ok && g === generation.current) {
              adoptMe(reconciled.me);
              adopt(reconciled.state);
              pendingSpaceProjection.current = false;
            }
          }
        }
      };
      // The queue always goes on: an action that throws is reported, and the next one still runs.
      chain.current = chain.current
        .then(step)
        .catch(async (error: unknown) => {
          console.error(error);
          done();
          if (g !== generation.current) return;
          notify("Something went wrong. Your last change may not have been saved.");
          if (inflight.current === 0) await load(true);
        })
        .catch((error: unknown) => console.error(error))
        .finally(done);
    },
    [notify, load, reload, adopt, adoptMe],
  );

  const run = useCallback(
    (action: Action): RunResult => {
      const m = mirror.current;
      const actor = meRef.current?.person_id;
      if (!m) return { ok: false, error: `${appName()} is still loading.` };
      if (!actor) return { ok: false, error: "Sign in first." };
      try {
        applyAction({ store: m, actor }, action);
        publish(settle({ store: m }));
        setNow(new Date());
      } catch (e) {
        if (e instanceof ProtocolError) return { ok: false, error: plainText(e.message) };
        console.error(e);
        return { ok: false, error: "Something went wrong. Try again." };
      }
      send(action, m.load());
      return { ok: true };
    },
    [publish, send],
  );

  const finish = useCallback(
    async (input: FinishInput): Promise<FinishResult> => {
      epoch.current += 1;
      const res = await finishWizard(input);
      await load(true);
      if (meRef.current?.reading) bringInMyChats(true);
      if (!res.ok) return { ok: false, error: plainText(res.error), code: res.code };
      setNow(new Date());
      return { ok: true, household_id: res.listing.household_id, listing_id: res.listing.id };
    },
    [load],
  );

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(t);
  }, [toast]);

  const value = useMemo<AppState>(
    () => ({ state, now, me, ready, profileCurrent, error, run, finish, reload, notify }),
    [state, now, me, ready, profileCurrent, error, run, finish, reload, notify],
  );

  return (
    <AppContext.Provider value={value}>
      {error ? (
        <p className="pl-banner" role="alert">
          {error}
        </p>
      ) : null}
      <ToastContext.Provider value={toast}>{children}</ToastContext.Provider>
    </AppContext.Provider>
  );
}
