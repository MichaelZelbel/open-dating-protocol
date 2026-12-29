import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AllowButton, allowSentence } from "@/components/OwnAccount";
import { OldProfileRepair } from "@/components/OldProfileRepair";
import { appName } from "@/config/settings";
import { connectChoices, profileGates } from "@/extensions/registry";
import type { Me } from "@/lib/cherishly/api";
import { db } from "@/lib/cherishly/client";
import { useLoginId } from "@/lib/cherishly/use-login-id";
import {
  ACCOUNT_PAGE,
  cameBackEmptyHanded,
  takeAccountReturn,
} from "@/lib/open-dating/account-return";
import { restoreSpace } from "@/lib/open-dating/auth";
import { bindPortableProfile, ensureCherishlyListing } from "@/lib/open-dating/bridge";
import {
  accountHomes,
  ConnectError,
  finishReturn,
  goToHome,
  SENTENCES,
  type AccountHome,
} from "@/lib/open-dating/connect-account";
import {
  claimPerson,
  draftFromFound,
  findProfile,
  otherListing,
  ProfileChanged,
  readyAnswers,
  type FoundProfile,
} from "@/lib/open-dating/found-profile";
import { AccountRefused, myDatingAccount, type DatingAccount } from "@/lib/open-dating/own-account";
import { profileOf } from "@/protocol/ops";
import { useDemo } from "@/state/demo";

type View =
  | { at: "wait"; text: string }
  | { at: "choose" }
  | { at: "allow"; account: DatingAccount }
  | { at: "found"; found: FoundProfile }
  | { at: "empty" | "connected" | "nothing" | "partner" | "repair" | "unknown" };

/** Where this member stands. Never asks for a new account: a login that has none may be about to bring one. */
async function whereTheyStand(me: Me, repair: boolean): Promise<View> {
  const [account, linked] = await Promise.all([myDatingAccount(), db().rpc("my_odp_link")]);
  if (linked.error) throw linked.error;
  const link = linked.data as { did?: string; space_uri?: string | null } | null;
  if (repair) return { at: "repair" };
  // someone else's account holds the profile this person is part of
  if (link?.space_uri && link.did !== account?.did) return { at: "partner" };
  if (!account) return link || me.household_id ? { at: "repair" } : { at: "choose" };
  if (account.state === "managed")
    return link && !link.space_uri ? { at: "repair" } : { at: "nothing" };
  const connection = account.state === "own" ? await restoreSpace() : null;
  if (!connection) return { at: "allow", account };
  if (link) return link.space_uri ? { at: "connected" } : { at: "repair" };
  const found = await findProfile(connection);
  if (found) return { at: "found", found };
  return me.household_id ? { at: "repair" } : { at: "empty" };
}

const WAIT = { at: "wait", text: "One moment. We are looking at your account." } as const;

export function ConnectAccount({ repair = false }: { repair?: boolean }) {
  const { me, ready, notify } = useDemo();
  const loginId = useLoginId();
  const navigate = useNavigate();
  const [view, setView] = useState<View>(WAIT);
  const [problem, setProblem] = useState("");
  // a new round starts the chooser afresh, with nothing pressed
  const [round, setRound] = useState(0);
  const started = useRef<string | null>(null);
  const person = me?.finished ? me : null;

  /** `back`: how they came back from their home; after a failure they stay here and read why. */
  const look = useCallback(
    async (who: Me, back?: "allowed" | "failed") => {
      try {
        const next = await whereTheyStand(who, repair);
        if (next.at === "empty" && back !== "failed") {
          notify("Your account is connected. Now make your profile.");
          return void navigate({ to: "/profile/new", replace: true });
        }
        if (next.at === "connected" && back === "allowed")
          notify(`Thank you. ${appName()} can keep your profile and chats up to date again.`);
        setView(next.at === "empty" ? { at: "choose" } : next);
      } catch (cause) {
        console.error(cause);
        setView({ at: "unknown" });
      }
    },
    [navigate, notify, repair],
  );

  useEffect(() => {
    if (!person || !loginId || started.current === loginId) return;
    started.current = loginId;
    void (async () => {
      const answer = takeAccountReturn();
      if (!answer) {
        const failed = cameBackEmptyHanded(loginId);
        if (failed) setProblem(SENTENCES.emptyHanded());
        return look(person, failed ? "failed" : undefined);
      }
      setView({ at: "wait", text: "One moment. We are connecting your account." });
      try {
        await finishReturn(answer, loginId);
      } catch (cause) {
        setProblem(cause instanceof ConnectError ? cause.message : SENTENCES.failed());
        const account =
          cause instanceof ConnectError && cause.connected
            ? await myDatingAccount().catch(() => null)
            : null;
        if (account) return setView({ at: "allow", account });
        return look(person, "failed");
      }
      await look(person, "allowed");
    })();
  }, [person, loginId, look]);

  // The browser's back button can show this page as it was left, without loading it again.
  useEffect(() => {
    const back = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      const left = Boolean(loginId && cameBackEmptyHanded(loginId));
      if (left) setProblem(SENTENCES.emptyHanded());
      setRound((n) => n + 1);
      if (person) void look(person, left ? "failed" : undefined);
    };
    window.addEventListener("pageshow", back);
    return () => window.removeEventListener("pageshow", back);
  }, [person, loginId, look]);

  const body = (): ReactNode => {
    if (!ready || loginId === undefined || (me && !me.finished))
      return <Waiting text={WAIT.text} />;
    if (!person || !loginId)
      return (
        <>
          <p>Sign in with your email first. After that you choose where your dating account is.</p>
          <Link
            to="/signin"
            search={{ next: ACCOUNT_PAGE }}
            className="pl-btn pl-btn-primary pl-btn-lg"
          >
            Sign in
          </Link>
        </>
      );
    switch (view.at) {
      case "wait":
        return <Waiting text={view.text} />;
      case "choose":
        return <WhereIsIt key={round} loginId={loginId} onProblem={setProblem} />;
      case "allow":
        return (
          <>
            <p>{allowSentence(view.account.state)}</p>
            <AllowButton account={view.account} />
            <ForgotHint />
          </>
        );
      case "found":
        return (
          <IsThisYou
            me={person}
            loginId={loginId}
            found={view.found}
            onProblem={setProblem}
            onLook={() => void look(person)}
            onOther={() => {
              setProblem("");
              setView({ at: "choose" });
            }}
          />
        );
      case "connected":
        return (
          <>
            <p>
              Your dating account is connected, and {appName()} may keep it up to date from this
              device.
            </p>
            <Link to="/profile" className="pl-btn pl-btn-primary">
              See my profile
            </Link>
          </>
        );
      case "nothing":
        return (
          <>
            <p>
              {appName()} already keeps a dating account for you, so there is nothing to connect.
            </p>
            <Link to="/profile" className="pl-btn pl-btn-primary">
              Go to my profile
            </Link>
          </>
        );
      case "partner":
        return (
          <>
            <p>
              You are part of a profile that someone else made. It is kept in their account, so
              there is nothing for you to connect.
            </p>
            <Link to="/profile" className="pl-btn pl-btn-primary">
              Go to my profile
            </Link>
          </>
        );
      case "repair":
        return <OldProfileRepair />;
      default:
        return (
          <>
            <p>We could not look at your account just now.</p>
            <button
              type="button"
              className="pl-btn pl-btn-primary"
              onClick={() => {
                setProblem("");
                setView(WAIT);
                void look(person);
              }}
            >
              Try again
            </button>
          </>
        );
    }
  };

  const content = body();
  // Before the opening the same rule as for making a profile stands in front of bringing one.
  const gated = person && !person.household_id && view.at !== "wait";
  return (
    <main id="main" className="pl-page pl-signin">
      <header className="pl-pagehead">
        <h1>
          {view.at === "found"
            ? "Is this your profile?"
            : "Use the dating account you already have"}
        </h1>
      </header>
      <div className="pl-form pl-account-form">
        {problem ? (
          <p className="pl-error" role="alert">
            {problem}
          </p>
        ) : null}
        {gated
          ? profileGates().reduceRight<ReactNode>((child, Gate) => <Gate>{child}</Gate>, content)
          : content}
      </div>
    </main>
  );
}

function Waiting({ text }: { text: string }) {
  return (
    <p role="status" aria-busy="true">
      {text}
    </p>
  );
}

const ForgotHint = () => (
  <p className="pl-fine">
    If you never chose a password, press &ldquo;Forgot?&rdquo; on the next page and use the code
    from the email.
  </p>
);

function WhereIsIt({
  loginId,
  onProblem,
}: {
  loginId: string;
  onProblem: (sentence: string) => void;
}) {
  const id = useId();
  const [homes, setHomes] = useState<AccountHome[] | null>(null);
  const [elsewhere, setElsewhere] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let here = true;
    void accountHomes()
      .catch(() => [])
      .then((known) => {
        if (!here) return;
        setHomes(known);
        // no names to offer: the address is still a way on
        if (!known.length) setElsewhere(true);
      });
    return () => {
      here = false;
    };
  }, []);

  const go = async (to: { known: string } | { typed: string }) => {
    setBusy(true);
    onProblem("");
    try {
      await goToHome(to, loginId);
    } catch (cause) {
      onProblem(cause instanceof ConnectError ? cause.message : SENTENCES.away());
      setBusy(false);
    }
  };

  if (!homes) return <Waiting text="One moment." />;
  return (
    <>
      <p>
        You sign in at the home of your account and allow {appName()} there. Your profile stays in
        that account.
      </p>
      <ForgotHint />
      <h2>Where is your account?</h2>
      <div className="pl-homes">
        {connectChoices().map((Choice, i) => (
          <Choice key={`choice-${i}`} go={(to) => void go(to)} busy={busy} />
        ))}
        {homes.map((home) => (
          <button
            key={home.id}
            type="button"
            className="pl-btn pl-btn-ghost pl-home-choice"
            disabled={busy}
            onClick={() => void go({ known: home.url })}
          >
            <span>{home.name}</span>
            {sameName(homes, home) ? <small>{new URL(home.url).host}</small> : null}
          </button>
        ))}
        {elsewhere ? null : (
          <button
            type="button"
            className="pl-btn pl-btn-ghost pl-home-choice"
            disabled={busy}
            onClick={() => setElsewhere(true)}
          >
            <span>Somewhere else</span>
          </button>
        )}
      </div>
      {elsewhere ? (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (typed.trim()) void go({ typed });
            else onProblem("Write the address of your account's home, or your handle.");
          }}
        >
          <label htmlFor={`${id}-place`}>The address of its home, or your handle</label>
          <input
            id={`${id}-place`}
            value={typed}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoComplete="off"
            placeholder="anna.example.com"
            onChange={(event) => setTyped(event.target.value)}
          />
          <button type="submit" className="pl-btn pl-btn-primary" disabled={busy}>
            {busy ? "One moment" : "Go there"}
          </button>
        </form>
      ) : null}
      <p className="pl-fine">
        No dating account yet? <Link to="/profile/new">Create your profile</Link> instead.
      </p>
    </>
  );
}

/** Two homes can have the same name; only then is the address shown to tell them apart. */
const sameName = (homes: AccountHome[], home: AccountHome) =>
  homes.some((other) => other !== home && other.name.trim().toLowerCase() === home.name.trim().toLowerCase());

const nameAndAge = ({ name, age }: { name: string; age: number | null }) =>
  age === null ? name : `${name}, ${age}`;

function IsThisYou({
  me,
  loginId,
  found,
  onProblem,
  onLook,
  onOther,
}: {
  me: Me;
  loginId: string;
  found: FoundProfile;
  onProblem: (sentence: string) => void;
  onLook: () => void;
  onOther: () => void;
}) {
  const { state, finish, reload, notify } = useDemo();
  const navigate = useNavigate();
  const only = found.people.length === 1;
  const [chosen, setChosen] = useState<number | null>(only ? 0 : null);
  const [busy, setBusy] = useState(false);

  const arrive = () => {
    notify(`Your profile is on ${appName()} now.`);
    void navigate({ to: "/profile", replace: true });
  };

  const use = async (index: number) => {
    setBusy(true);
    onProblem("");
    try {
      const connection = await restoreSpace();
      if (!connection) return onLook();
      const { key, record } = await claimPerson(connection, found, index, me.age);
      if (state && me.household_id && profileOf(state, me.household_id)) {
        // the profile was made here before, and only the connection is left to finish
        await ensureCherishlyListing(connection);
        await bindPortableProfile(key);
        await reload();
        return arrive();
      }
      window.sessionStorage.setItem(`odp_import_owner:${connection.did}`, key);
      const listing = await otherListing(connection);
      const answers = readyAnswers(record, listing, key);
      const result = answers ? await finish(answers) : null;
      if (result?.ok) return arrive();
      if (result && ["space_auth", "space_link", "space_write", "network"].includes(result.code))
        return onProblem(result.error);
      // something this app asks is not in the profile: only that is left to answer
      draftFromFound(record, listing, key, loginId);
      notify("We filled in what your profile says. Please answer the rest.", "stays");
      void navigate({ to: "/profile/new", replace: true });
    } catch (cause) {
      console.error(cause);
      if (cause instanceof ProfileChanged) onLook();
      onProblem(
        cause instanceof ProfileChanged || cause instanceof AccountRefused
          ? cause.message
          : `Your profile could not be connected just now. It is unchanged in your account. Try again.`,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p>
        We found this profile in your account:{" "}
        <strong>{only && found.people[0] ? nameAndAge(found.people[0]) : found.name}</strong>.
      </p>
      {only ? null : (
        <fieldset className="pl-fieldset">
          <legend>Which of them is you?</legend>
          {found.people.map((person, index) => (
            <label key={index} className="pl-radio">
              <input
                type="radio"
                name="who"
                checked={chosen === index}
                onChange={() => setChosen(index)}
              />
              <span>{nameAndAge(person)}</span>
            </label>
          ))}
        </fieldset>
      )}
      <button
        type="button"
        className="pl-btn pl-btn-primary pl-btn-lg"
        disabled={busy || chosen === null}
        onClick={() => chosen !== null && void use(chosen)}
      >
        {busy ? "One moment" : `Use this profile on ${appName()}`}
      </button>
      <p className="pl-fine">
        It stays in your account, and other apps go on showing it as before.
      </p>
      <p className="pl-fine">
        Not your profile?{" "}
        <button type="button" className="pl-linkbtn" disabled={busy} onClick={onOther}>
          Use a different account
        </button>
      </p>
    </>
  );
}
