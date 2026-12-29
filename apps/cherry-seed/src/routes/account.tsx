import { appName, PROVIDER_LABEL, type SignInProvider } from "@/config/settings";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { TryAgain } from "@/components/CouldNotReach";
import { Confirm } from "@/components/Confirm";
import { openerProps } from "@/components/confirm-focus";
import { Portrait } from "@/components/ListingCard";
import {
  myBlocks,
  myIdentities,
  myInvites,
  rotateKey,
  setEmailNotifications,
  signOut,
  signOutEverywhere,
  unblockHousehold,
  type Blocked,
  type Done,
} from "@/lib/cherishly/api";
import { copyText } from "@/lib/clipboard";
import { AccountSlots } from "@/extensions/slots";
import { LeaveOrDelete } from "@/components/LeaveOrDelete";
import { OwnAccountSettings } from "@/components/OwnAccount";
import { ProfileHomeSettings } from "@/components/ProfileHomeSettings";
import { plainText } from "@/lib/plain";
import { useProfileLinked, type ProfileLink } from "@/lib/cherishly/use-profile-link";
import {
  ago,
  householdSummary,
  meetText,
  openToText,
  accountTitle,
  whenText,
  whereLine,
} from "@/lib/format";
import { personalMcpAddress, siteOrigin } from "@/lib/mcp-address";
import { genderText, isPlain } from "@/protocol/matching";
import { householdOfPerson, mandateOf, profileOf } from "@/protocol/ops";
import { activityDoorLabel, isLive } from "@/protocol/rules";
import type { Household, Listing, Mandate, State } from "@/protocol/types";
import { useDemo, useRequireSignIn, type Me } from "@/state/demo";
import { StillLoading } from "@/components/StillLoading";

export const Route = createFileRoute("/account")({
  head: () => ({
    meta: [
      { title: `Your account | ${appName()}` },
      {
        name: "description",
        content: "Your account: your profile at a glance, your assistant and your settings.",
      },
    ],
  }),
  component: Account,
});

const MAY: { key: keyof Mandate["may"]; label: string; hint: string }[] = [
  {
    key: "browse",
    label: "Search profiles for you",
    // the assistant's list of likes is a read like Browse, so it needs this switch too
    hint: "It only sees profiles that fit you, never a full list. It needs this to read your likes too.",
  },
  {
    key: "post_listings",
    label: "Create, change and hide your profile for you",
    hint: "Each change is marked as made by your assistant.",
  },
  {
    key: "send_likes",
    label: "Send likes for you",
    hint: "Each one is marked as sent by your assistant.",
  },
  {
    key: "answer_likes",
    label: "Reply to likes for you",
    hint: "Yes or not this time. A yes is a match and starts a chat.",
  },
  {
    key: "say_yes",
    label: "My assistant may say yes to a like",
    hint: "Turn it off and your assistant can still say not this time, but a yes stays yours.",
  },
  {
    key: "chat",
    label: "Read and write your chats for you",
    hint: 'The other side sees a small "via assistant" mark.',
  },
];

function Switch({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint: string;
}) {
  return (
    <label className="pl-switch">
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="pl-switch-track" aria-hidden="true" />
      <span className="pl-switch-text">
        <strong>{label}</strong>
        <small>{hint}</small>
      </span>
    </label>
  );
}

// Where the profile stands, in one short phrase.
function ProfileState({
  l,
  now,
  held,
  reading,
  linked,
}: {
  l: Listing;
  now: Date;
  held?: boolean;
  reading?: boolean;
  /** whether the profile has its link to the member's own account */
  linked?: ProfileLink;
}) {
  const on = isLive(l, now) && !held && !reading && linked === true;
  return (
    <p className="pl-what">
      <span className={`pl-state ${on ? "pl-state-on" : ""}`}>
        {l.status === "off"
          ? "Hidden from Browse"
          : held
            ? "Hidden while we look at it"
            : reading || linked === false
              ? "Not in Browse yet"
              : linked === null
                ? "Checking Browse"
                : linked === "failed"
                  ? "Browse could not be checked. Trying again."
                  : on
                    ? "Visible in Browse"
                    : "Its time window is over"}
      </span>
    </p>
  );
}

export function Account() {
  const { state, me } = useDemo();
  const allowed = useRequireSignIn();
  if (!state || !allowed || !me) {
    return (
      <main id="main" className="pl-page">
        <header className="pl-pagehead">
          <h1>Your account</h1>
        </header>
        <StillLoading heading="h2">Loading your account&hellip;</StillLoading>
      </main>
    );
  }
  const h = householdOfPerson(state, me.person_id);
  return h ? <AccountOf state={state} me={me} h={h} /> : <NoAccount me={me} />;
}

function NoAccount({ me }: { me: Me }) {
  return (
    <main id="main" className="pl-page pl-home">
      <header className="pl-pagehead">
        <h1>Your account</h1>
        <p>Hello {me.name}. Your profile is ready to create.</p>
      </header>
      <Link to="/profile/new" className="pl-btn pl-btn-primary pl-btn-lg">
        Create your profile
      </Link>
      <AssistantWaitsForProfile />
      <AccountSlots />
      <ProfileHomeSettings />
      <OwnAccountSettings />
      <AccountSection me={me} soleMember={false} householdId={null} hasProfile={false} />
    </main>
  );
}

export function AssistantWaitsForProfile() {
  return (
    <section className="pl-section" aria-labelledby="assistant">
      <h2 id="assistant">What your AI assistant may do for you</h2>
      <p className="pl-lede-sm">
        You can switch your assistant on once your profile exists.{" "}
        <Link to="/profile/new">Create your profile</Link>
      </p>
    </section>
  );
}

export function BlockedSection() {
  const { notify, reload } = useDemo();
  const [list, setList] = useState<Blocked[] | null>(null);
  const [failed, setFailed] = useState(false);
  // the profile that is being unblocked right now
  const [busy, setBusy] = useState("");
  const read = useCallback(async () => {
    const r = await myBlocks();
    setFailed(!r.ok);
    if (r.ok) setList(r.blocks);
  }, []);
  useEffect(() => void read(), [read]);
  const unblock = async (b: Blocked) => {
    setBusy(b.household_id);
    const r = await unblockHousehold(b.household_id);
    setBusy("");
    if (!r.ok) return notify(r.error, "stays");
    setList((l) => (l ?? []).filter((x) => x.household_id !== b.household_id));
    await reload();
    notify(`${b.display_name} is unblocked.`);
  };
  if (failed && !list)
    return (
      <section className="pl-section" aria-labelledby="blocked">
        <h2 id="blocked">Blocked</h2>
        <p role="alert">We could not load the profiles you blocked. They are still blocked.</p>
        <TryAgain small retry={read} />
      </section>
    );
  if (!list || list.length === 0) return null;
  return (
    <section className="pl-section" aria-labelledby="blocked">
      <h2 id="blocked">Blocked</h2>
      <p className="pl-lede-sm">
        You and these profiles do not see each other. Unblocking opens your chat again.
      </p>
      <ul className="pl-permlist">
        {list.map((b) => (
          <li key={b.household_id}>
            <div>
              <strong>{b.display_name}</strong>
            </div>
            <button
              type="button"
              className="pl-btn pl-btn-ghost pl-btn-sm"
              disabled={Boolean(busy)}
              onClick={() => void unblock(b)}
            >
              {busy === b.household_id ? "Unblocking\u2026" : "Unblock"}{" "}
              <span className="pl-sr">{b.display_name}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function AccountOf({ state, me, h }: { state: State; me: Me; h: Household }) {
  const { now, run, notify } = useDemo();
  const self = h.people.find((p) => p.id === me.person_id);
  const profile = profileOf(state, h.id);
  const activity = state.activity.filter((a) => a.household_id === h.id).slice(0, 8);
  const mandate = mandateOf(state, me.person_id);
  const linked = useProfileLinked(h.id);

  const [invites, setInvites] = useState<{ person_id: string; name: string; token: string }[]>([]);
  const pendingCount = h.people.filter((p) => !p.joined).length;
  useEffect(() => {
    if (pendingCount === 0) return setInvites([]);
    let alive = true;
    void myInvites().then((r) => {
      if (alive && r.ok) setInvites(r.invites);
    });
    return () => {
      alive = false;
    };
  }, [pendingCount, h.id]);

  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);

  const copy = (text: string, done: string) => {
    void copyText(text).then((ok) =>
      ok ? notify(done) : notify("Copy did not work here. Select the text instead.", "stays"),
    );
  };

  return (
    <main id="main" className="pl-page pl-home">
      <header className="pl-pagehead">
        <h1>{accountTitle(h)}</h1>
        <p>Your profile at a glance, your assistant and your settings.</p>
      </header>

      <div className="pl-row">
        <Link to="/browse" className="pl-btn pl-btn-primary pl-btn-lg">
          Browse profiles
        </Link>
        <Link to="/likes" search={{ tab: "incoming" }} className="pl-btn pl-btn-ghost pl-btn-lg">
          See your likes
        </Link>
      </div>

      <section className="pl-section" aria-labelledby="hh">
        <div className="pl-household">
          <Portrait h={h} eager />
          <div>
            <h2 id="hh">{h.display_name}</h2>
            <p className="pl-meta">{householdSummary(h)}</p>
            {profile ? (
              <ProfileState
                l={profile}
                now={now}
                held={Boolean(me?.held)}
                reading={Boolean(me?.reading)}
                linked={linked}
              />
            ) : null}
            {h.about ? <p className="pl-about">{h.about}</p> : null}
            {profile ? <ListingSummary l={profile} /> : null}
            <div className="pl-row">
              {profile ? (
                <>
                  <Link to="/profile" className="pl-btn pl-btn-primary pl-btn-sm">
                    Change my profile
                  </Link>
                  {profile.status === "on" ? (
                    <button
                      type="button"
                      className="pl-btn pl-btn-ghost pl-btn-sm"
                      onClick={() => {
                        const r = run({ type: "removeListing", listing_id: profile.id });
                        if (!r.ok) notify(r.error, "stays");
                      }}
                    >
                      Hide from Browse
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="pl-btn pl-btn-ghost pl-btn-sm"
                      onClick={() => {
                        const r = run({ type: "turnBackOn", listing_id: profile.id });
                        if (!r.ok) notify(r.error, "stays");
                      }}
                    >
                      Show in Browse again
                    </button>
                  )}
                </>
              ) : (
                <Link to="/profile/new" className="pl-btn pl-btn-primary pl-btn-sm">
                  Create your profile
                </Link>
              )}
            </div>
            <p className="pl-verify">
              {self?.verified
                ? "You are verified."
                : `Not verified. Verification needs a real identity check, which ${appName()} does not have yet, so nobody can mark themselves verified.`}
            </p>
          </div>
        </div>

        {h.people.some((p) => !p.joined) ? (
          <ul className="pl-people-list">
            {h.people
              .filter((p) => !p.joined)
              .map((p) => {
                const invite = invites.find((i) => i.person_id === p.id);
                const link = invite ? `${origin || siteOrigin()}/join/${invite.token}` : "";
                return (
                  <li key={p.id}>
                    <h3>
                      {p.name}
                      {p.age ? `, ${p.age}` : ""}
                    </h3>
                    <p className="pl-meta">{genderText(p)}, part of your profile, no login</p>
                    {link ? (
                      <details className="pl-details">
                        <summary>Give {p.name} a login of their own (optional)</summary>
                        <div className="pl-details-body">
                          <p className="pl-fine">
                            Not needed: you can do everything for your profile. If {p.name} would
                            like to answer and write too, send this personal link. It works once.
                            With a login, {p.name} can read all the chats of your profile, also
                            earlier ones from another app.
                          </p>
                          <div className="pl-copyrow">
                            <code>{link}</code>
                            <button
                              type="button"
                              className="pl-btn pl-btn-ghost pl-btn-sm"
                              onClick={() => copy(link, `Login link for ${p.name} copied.`)}
                            >
                              Copy link
                            </button>
                          </div>
                        </div>
                      </details>
                    ) : null}
                  </li>
                );
              })}
          </ul>
        ) : null}
      </section>

      <AccountSlots />
      <AssistantSection me={me} mandate={mandate} />

      <BlockedSection />

      <section className="pl-section" aria-labelledby="act">
        <h2 id="act">Recent activity</h2>
        {activity.length === 0 ? (
          <p className="pl-fine">Nothing yet.</p>
        ) : (
          <ul className="pl-activity">
            {activity.map((a) => (
              <li key={a.id}>
                <span className={`pl-door-label door-${a.door}`}>{activityDoorLabel(a.door)}</span>
                <span>{plainText(a.text)}</span>
                <time dateTime={a.at}>{ago(a.at, now)}</time>
              </li>
            ))}
          </ul>
        )}
      </section>

      <ProfileHomeSettings />
      <OwnAccountSettings />

      <AccountSection
        me={me}
        householdId={h.id}
        soleMember={!h.people.some((p) => p.joined && p.id !== me.person_id)}
      />
    </main>
  );
}

function ListingSummary({ l }: { l: Listing }) {
  return (
    <>
      {l.note ? <p className="pl-note">{l.note}</p> : null}
      <p className="pl-meta">
        Would like to meet {meetText(l)}. Open to {openToText(l.open_to).toLowerCase()}.{" "}
        {whereLine(l)}. {whenText(l.when)}.
      </p>
    </>
  );
}

/** The most likes a day anybody may allow, as the server keeps it. */
const LIKES_PER_DAY_MOST = 50;

// Where date likes exist, the reply switch also names the third answer to one.
const ANSWER_WITH_FRIENDS =
  "Yes, yes as friends, or not this time. A yes is a match and starts a chat.";

function AssistantSection({ me, mandate }: { me: Me; mandate: Mandate }) {
  const { state, run, notify, reload } = useDemo();
  const plain = isPlain(state?.choices?.open_to);
  const [origin, setOrigin] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => setOrigin(window.location.origin), []);
  const address = fresh ? personalMcpAddress(origin, fresh) : "";

  const make = () => {
    setConfirm(false);
    void rotateKey().then((r) => {
      if (!r.ok) return notify(r.error, "stays");
      setFresh(r.key);
      void reload();
    });
  };

  return (
    <section className="pl-section" aria-labelledby="assistant">
      <h2 id="assistant">What your AI assistant may do for you</h2>
      <p className="pl-lede-sm">
        Optional. This only matters if you connect an AI assistant such as ChatGPT or Claude. All of
        these are off until you switch them on.
      </p>
      <div className="pl-switches">
        {MAY.map((m) => (
          <Switch
            key={m.key}
            checked={mandate.may[m.key]}
            label={m.label}
            hint={m.key === "answer_likes" && !plain ? ANSWER_WITH_FRIENDS : m.hint}
            onChange={(v) => run({ type: "setMandate", may: { [m.key]: v } })}
          />
        ))}
      </div>
      <div className="pl-limit">
        <label htmlFor="perday">Most likes per day, you and your assistant together</label>
        {mandate.limit_fixed ? (
          <output id="perday" aria-live="polite">
            {mandate.likes_per_day}
          </output>
        ) : (
          <div className="pl-stepper">
            <button
              type="button"
              className="pl-btn pl-btn-ghost"
              aria-label="One like fewer per day"
              disabled={mandate.likes_per_day <= 0}
              onClick={() => run({ type: "setMandate", likes_per_day: mandate.likes_per_day - 1 })}
            >
              &minus;
            </button>
            <output id="perday" aria-live="polite">
              {mandate.likes_per_day}
            </output>
            <button
              type="button"
              className="pl-btn pl-btn-ghost"
              aria-label="One like more per day"
              disabled={mandate.likes_per_day >= LIKES_PER_DAY_MOST}
              onClick={() => run({ type: "setMandate", likes_per_day: mandate.likes_per_day + 1 })}
            >
              +
            </button>
          </div>
        )}
      </div>

      <div className="pl-mcp">
        <h3>Connect an AI assistant (optional)</h3>
        {fresh ? (
          <>
            <p>
              Give your assistant this address. It is shown only now: copy it before you leave the
              page. Anyone who has it can act for you within what you allowed above.
            </p>
            <div className="pl-copyrow">
              <code>{address}</code>
              <button
                type="button"
                className="pl-btn pl-btn-ghost pl-btn-sm"
                onClick={() =>
                  void copyText(address).then((ok) =>
                    ok
                      ? notify("Address copied.")
                      : notify("Copy did not work here. Select the text instead.", "stays"),
                  )
                }
              >
                Copy address
              </button>
            </div>
          </>
        ) : me.has_assistant_key ? (
          <p>
            You have an address. It was shown once when you made it. If you lost it, or think
            someone else has it, make a new one: the old one stops working at once.
          </p>
        ) : (
          <p>
            Create an address and give it to your assistant. With it, your assistant can act for you
            on the same profiles you see here.
          </p>
        )}
        {confirm ? (
          <Confirm
            openerKey="assistant-address"
            question="Make a new address? The old one stops working at once."
            yes="Yes, replace it"
            no="Keep the old one"
            onYes={make}
            onNo={() => setConfirm(false)}
          />
        ) : (
          <button
            type="button"
            className="pl-btn pl-btn-ghost pl-btn-sm"
            {...openerProps("assistant-address")}
            onClick={() => (me.has_assistant_key || fresh ? setConfirm(true) : make())}
          >
            {me.has_assistant_key || fresh ? "Create a new address" : "Create my address"}
          </button>
        )}
        <p className="pl-fine">
          If your assistant asks for a key, use the part of the address after <code>key=</code>. If
          it asks for a header, use the name <code>Authorization</code> and the value{" "}
          <code>Bearer</code>, a space, and then the key.{" "}
          <Link to="/protocol" hash="connect">
            How to connect one
          </Link>
        </p>
      </div>
    </section>
  );
}

const SIGN_IN_WAYS: Record<"email" | SignInProvider, { label: string; note?: string }> = {
  email: { label: "Email", note: "password or a code" },
  google: { label: PROVIDER_LABEL.google },
  discord: { label: PROVIDER_LABEL.discord },
};

function WaysToSignIn({ providers }: { providers: string[] }) {
  const ways = providers.filter((p): p is keyof typeof SIGN_IN_WAYS => p in SIGN_IN_WAYS);
  if (!ways.length) return null;
  return (
    <>
      <h3>Ways to sign in</h3>
      <ul className="pl-plain">
        {ways.map((p) => (
          <li key={p}>
            {SIGN_IN_WAYS[p].label}
            {SIGN_IN_WAYS[p].note ? (
              <span className="pl-fine"> ({SIGN_IN_WAYS[p].note})</span>
            ) : null}
          </li>
        ))}
      </ul>
    </>
  );
}

// Only for an account with an address: an account made in Telegram is never mailed.
function EmailSwitch({ me }: { me: Me }) {
  const { reload, notify } = useDemo();
  const [emails, setEmails] = useState(me.email_notifications);
  useEffect(() => setEmails(me.email_notifications), [me.email_notifications]);
  return (
    <div className="pl-switches" id="emails">
      <label className="pl-switch">
        <input
          type="checkbox"
          role="switch"
          checked={emails}
          onChange={(e) => {
            const on = e.target.checked;
            setEmails(on);
            void setEmailNotifications(on).then(async (r) => {
              if (!r.ok) {
                setEmails(!on);
                return notify(r.error, "stays");
              }
              await reload();
              notify(on ? "Emails are on." : "Emails are off.");
            });
          }}
        />
        <span className="pl-switch-track" aria-hidden="true" />
        <span className="pl-switch-text">
          <strong>Email me when something happens</strong>
          <small>
            A new like, a new match, a new message (at most one email an hour per chat).
          </small>
        </span>
      </label>
    </div>
  );
}

export function AccountSection({
  me,
  householdId,
  soleMember,
  hasProfile = true,
}: {
  me: Me;
  householdId: string | null;
  soleMember: boolean;
  hasProfile?: boolean;
}) {
  const { reload, notify } = useDemo();
  const [identities, setIdentities] = useState<string[]>([]);
  useEffect(() => {
    void myIdentities().then(setIdentities);
  }, []);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  const leave = async (fn: () => Promise<Done>, text: string) => {
    setBusy(true);
    const res = await fn();
    setBusy(false);
    if (!res.ok) {
      notify(res.error, "stays");
      return res;
    }
    await reload();
    if ("warning" in res && typeof res.warning === "string") notify(res.warning, "stays");
    else notify(text);
    void navigate({ to: "/" });
    return res;
  };

  return (
    <section className="pl-section" aria-labelledby="account">
      <h2 id="account">{hasProfile ? "Your account" : "Your login"}</h2>
      <p className="pl-meta">
        {me.email
          ? `Signed in as ${me.name}, ${me.email}.`
          : `Signed in as ${me.name}. Signed in with ${me.signed_in_with ?? "another app"}.`}
      </p>
      {me.email ? <WaysToSignIn providers={identities} /> : null}
      {me.email ? <EmailSwitch me={me} /> : null}
      <div className="pl-row">
        <button
          type="button"
          className="pl-btn pl-btn-ghost pl-btn-sm"
          disabled={busy}
          onClick={() => void leave(() => signOut(), "Signed out. See you soon.")}
        >
          Sign out
        </button>
        <button
          type="button"
          className="pl-btn pl-btn-ghost pl-btn-sm"
          disabled={busy}
          onClick={() => void leave(() => signOutEverywhere(), "Signed out on every device.")}
        >
          Sign out everywhere
        </button>
      </div>
      <LeaveOrDelete
        householdId={householdId}
        alone={soleMember}
        hasProfile={hasProfile}
        busy={busy}
        end={leave}
      />
    </section>
  );
}
