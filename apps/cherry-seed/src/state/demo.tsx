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
import { createStreetState } from "@/protocol/demo-data";
import { settle } from "@/protocol/ops";
import { ProtocolError } from "@/protocol/rules";
import { MemoryStore } from "@/protocol/store";
import type { State } from "@/protocol/types";
import {
  finishWizard,
  invalidateSpaceIndex,
  loadStreet,
  pendingInvite,
  runAction,
  type FinishInput,
  type Me,
} from "@/lib/cherishly/api";
import { db } from "@/lib/cherishly/client";
import { syncPortableFromState } from "@/lib/open-dating/bridge";
import { isQuietPath } from "@/extensions/registry";

export type { Me } from "@/lib/cherishly/api";

type RunResult = { ok: true } | { ok: false; error: string };
type FinishResult =
  { ok: true; household_id: string; light_id: string } | { ok: false; error: string };

type AppState = {
  // null on the server and until the street has loaded: nothing is read during render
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
  reload: () => Promise<void>;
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

// The street lives in the database (src/lib/cherishly). The browser keeps a copy of what this
// person may see, applies an action to it at once (so the screen answers instantly and mistakes are
// refused before anything is sent), sends the same action to the database, and then takes the
// database's street as the truth.
export function DemoProvider({ children }: { children: ReactNode }) {
  const mirror = useRef<MemoryStore | null>(null);
  const meRef = useRef<Me | null>(null);
  const inflight = useRef(0);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const pendingSpaceProjection = useRef(false);
  const lastJson = useRef("");
  const epoch = useRef(0);
  const asked = useRef(false);

  const [state, setState] = useState<State | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [me, setMe] = useState<Me | null>(null);
  const [ready, setReady] = useState(false);
  const [profileCurrent, setProfileCurrent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);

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

  // The database's street is the truth: put it in the local copy and on screen.
  const adopt = useCallback(
    (next: State) => {
      if (!mirror.current) mirror.current = new MemoryStore(() => createStreetState(new Date()));
      mirror.current.save(next);
      publish(settle({ store: mirror.current }));
    },
    [publish],
  );

  const load = useCallback(
    async (force: boolean) => {
      if (!force && inflight.current > 0) return;
      const e = epoch.current;
      const res = await loadStreet((early, person, profilesReady) => {
        if (e !== epoch.current || (!force && inflight.current > 0)) return;
        // On a routine refresh, keep the current board until the ordinary profiles are verified.
        if (!profilesReady && ready && person?.person_id === meRef.current?.person_id) return;
        setProfileCurrent(profilesReady);
        adoptMe(person);
        setReady(true);
        setError(null);
        adopt(early);
      });
      // a reply that raced an action or a sign-in is dropped
      if (e !== epoch.current || (!force && inflight.current > 0)) return;
      if (!res.ok) {
        if (!ready || !profileCurrent)
          setError(`${appName()} could not finish loading your profile. Reload to try again.`);
        return;
      }
      setProfileCurrent(true);
      adoptMe(res.me);
      setReady(true);
      setError(null);
      adopt(res.state);
    },
    [adopt, adoptMe, ready, profileCurrent],
  );

  const reload = useCallback(async () => {
    epoch.current += 1;
    lastJson.current = "";
    await load(true);
  }, [load]);

  // The together pages promise that nothing is sent, so the street is not loaded or kept in step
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

  useEffect(() => {
    // Signing in, out, or confirming an email in this tab or another one changes who looks.
    const { data } = db().auth.onAuthStateChange((event) => {
      if (
        event === "SIGNED_IN" ||
        event === "SIGNED_OUT" ||
        event === "USER_UPDATED" ||
        event === "PASSWORD_RECOVERY"
      ) {
        if (quietRef.current) {
          // drop any reply that was on its way for the person before
          epoch.current += 1;
          started.current = false;
        } else window.setTimeout(() => void reload(), 0);
      }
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

  const send = useCallback(
    (action: Action, snapshot: State) => {
      inflight.current += 1;
      const e = epoch.current;
      chain.current = chain.current.then(async () => {
        const profileAction = ["turnOnLight", "editLight", "turnOffLight", "turnBackOn", "updateProfile", "updatePartner"].includes(action.type);
        if (profileAction && pendingSpaceProjection.current) {
          invalidateSpaceIndex();
          const reconciled = await loadStreet();
          inflight.current -= 1;
          if (reconciled.ok) {
            pendingSpaceProjection.current = false;
            adoptMe(reconciled.me); adopt(reconciled.state);
            notify("Your profile is current. Please make that change again.");
          } else notify(`Your profile is saved, but ${appName()} could not catch up. Try again shortly.`);
          return;
        }
        if (profileAction) {
          try {
            if (!meRef.current) throw new Error("Sign in first");
            await syncPortableFromState(meRef.current, snapshot);
          } catch (error) {
            inflight.current -= 1;
            notify(error instanceof Error ? error.message : "Could not save your profile");
            await load(true);
            return;
          }
        }
        const res = await runAction(action);
        inflight.current -= 1;
        if (e !== epoch.current) return;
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
            const reconciled = await loadStreet();
            if (reconciled.ok) {
              adoptMe(reconciled.me); adopt(reconciled.state);
              pendingSpaceProjection.current = false;
            }
          }
        }
      });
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
      if (!res.ok) return { ok: false, error: plainText(res.error) };
      setNow(new Date());
      return { ok: true, household_id: res.light.household_id, light_id: res.light.id };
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
      {children}
      <div className="pl-toast-region" role="status" aria-live="polite">
        {toast ? (
          <p className="pl-toast" key={toast.id}>
            {toast.text}
          </p>
        ) : null}
      </div>
    </AppContext.Provider>
  );
}
