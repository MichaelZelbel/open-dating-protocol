import { appName, PROVIDER_LABEL, type SignInProvider } from "@/config/settings";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Portrait } from "@/components/LightCard";
import {
  deleteAccount,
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
import { ProfileHomeSettings } from "@/components/ProfileHomeSettings";
import { plainText } from "@/lib/plain";
import {
  ago,
  householdSummary,
  meetText,
  openToText,
  porchTitle,
  whenText,
  whereLine,
} from "@/lib/format";
import { personalMcpAddress, siteOrigin } from "@/lib/mcp-address";
import { genderText } from "@/protocol/matching";
import { householdOfPerson, mandateOf, profileOf } from "@/protocol/ops";
import { isLive } from "@/protocol/rules";
import type { Household, Light, Mandate, State } from "@/protocol/types";
import { useDemo, useRequireSignIn, type Me } from "@/state/demo";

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
    hint: "It only sees profiles that fit you, never a full list.",
  },
  {
    key: "post_lights",
    label: "Create, change and hide your profile for you",
    hint: "Each change is marked as made by your assistant.",
  },
  {
    key: "send_knocks",
    label: "Send likes for you",
    hint: "Each one is marked as sent by your assistant.",
  },
  {
    key: "answer_knocks",
    label: "Reply to likes for you",
    hint: "Yes or not this time. A yes is a match and starts a chat.",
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
function ProfileState({ l, now, held }: { l: Light; now: Date; held?: boolean }) {
  const on = isLive(l, now) && !held;
  return (
    <p className="pl-what">
      <span className={`pl-state ${on ? "pl-state-on" : ""}`}>
        {l.status === "off"
          ? "Hidden from Browse"
          : held
            ? "Hidden while we look at it"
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
        <div className="pl-loading" aria-busy="true">
          <p>Loading your account&hellip;</p>
        </div>
      </main>
    );
  }
  const h = householdOfPerson(state, me.person_id);
  return h ? <PorchOf state={state} me={me} h={h} /> : <NoPorch me={me} />;
}

function NoPorch({ me }: { me: Me }) {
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

function BlockedSection() {
  const { notify, reload } = useDemo();
  const [list, setList] = useState<Blocked[] | null>(null);
  useEffect(() => {
    void myBlocks().then((r) => setList(r.ok ? r.blocks : []));
  }, []);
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
              onClick={() =>
                void unblockHousehold(b.household_id).then(async (r) => {
                  if (!r.ok) return notify(r.error);
                  setList((l) => (l ?? []).filter((x) => x.household_id !== b.household_id));
                  await reload();
                  notify(`${b.display_name} is unblocked.`);
                })
              }
            >
              Unblock
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PorchOf({ state, me, h }: { state: State; me: Me; h: Household }) {
  const { now, run, notify } = useDemo();
  const self = h.people.find((p) => p.id === me.person_id);
  const profile = profileOf(state, h.id);
  const activity = state.activity.filter((a) => a.household_id === h.id).slice(0, 8);
  const mandate = mandateOf(state, me.person_id);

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
      notify(ok ? done : "Copy did not work here. Select the text instead."),
    );
  };

  return (
    <main id="main" className="pl-page pl-home">
      <header className="pl-pagehead">
        <h1>{porchTitle(h)}</h1>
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
            {profile ? <ProfileState l={profile} now={now} held={Boolean(me?.held)} /> : null}
            {h.about ? <p className="pl-about">{h.about}</p> : null}
            {profile ? <LightSummary l={profile} /> : null}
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
                        const r = run({ type: "turnOffLight", light_id: profile.id });
                        if (!r.ok) notify(r.error);
                      }}
                    >
                      Hide from Browse
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="pl-btn pl-btn-ghost pl-btn-sm"
                      onClick={() => {
                        const r = run({ type: "turnBackOn", light_id: profile.id });
                        if (!r.ok) notify(r.error);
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
                <span className={`pl-door-label door-${a.door}`}>
                  {a.door === "assistant" ? "Assistant" : "Person"}
                </span>
                <span>{plainText(a.text)}</span>
                <time dateTime={a.at}>{ago(a.at, now)}</time>
              </li>
            ))}
          </ul>
        )}
      </section>

      <ProfileHomeSettings />

      <AccountSection
        me={me}
        householdId={h.id}
        soleMember={!h.people.some((p) => p.joined && p.id !== me.person_id)}
      />
    </main>
  );
}

function LightSummary({ l }: { l: Light }) {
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

function AssistantSection({ me, mandate }: { me: Me; mandate: Mandate }) {
  const { run, notify, reload } = useDemo();
  const [origin, setOrigin] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => setOrigin(window.location.origin), []);
  const address = fresh ? personalMcpAddress(origin, fresh) : "";

  const make = () => {
    setConfirm(false);
    void rotateKey().then((r) => {
      if (!r.ok) return notify(r.error);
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
            hint={m.hint}
            onChange={(v) => run({ type: "setMandate", may: { [m.key]: v } })}
          />
        ))}
      </div>
      <div className="pl-limit">
        <label htmlFor="perday">Most likes per day, you and your assistant together</label>
        {mandate.limit_fixed ? (
          <output id="perday" aria-live="polite">
            {mandate.knocks_per_day}
          </output>
        ) : (
          <div className="pl-stepper">
            <button
              type="button"
              className="pl-btn pl-btn-ghost"
              aria-label="One like fewer per day"
              onClick={() =>
                run({ type: "setMandate", knocks_per_day: mandate.knocks_per_day - 1 })
              }
            >
              &minus;
            </button>
            <output id="perday" aria-live="polite">
              {mandate.knocks_per_day}
            </output>
            <button
              type="button"
              className="pl-btn pl-btn-ghost"
              aria-label="One like more per day"
              onClick={() =>
                run({ type: "setMandate", knocks_per_day: mandate.knocks_per_day + 1 })
              }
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
                    notify(
                      ok ? "Address copied." : "Copy did not work here. Select the text instead.",
                    ),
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
            Create an address and give it to your assistant. It speaks MCP over HTTP and acts for
            you on the same profiles you see here.
          </p>
        )}
        {confirm ? (
          <div className="pl-row">
            <button type="button" className="pl-btn pl-btn-danger pl-btn-sm" onClick={make}>
              Yes, replace it
            </button>
            <button
              type="button"
              className="pl-btn pl-btn-ghost pl-btn-sm"
              onClick={() => setConfirm(false)}
            >
              Keep the old one
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="pl-btn pl-btn-ghost pl-btn-sm"
            onClick={() => (me.has_assistant_key || fresh ? setConfirm(true) : make())}
          >
            {me.has_assistant_key || fresh ? "Create a new address" : "Create my address"}
          </button>
        )}
        <p className="pl-fine">
          Also accepted as a header: <code>Authorization: Bearer</code> and the part after{" "}
          <code>key=</code>.{" "}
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
  const [emails, setEmails] = useState(me.email_notifications);
  useEffect(() => setEmails(me.email_notifications), [me.email_notifications]);
  const [identities, setIdentities] = useState<string[]>([]);
  useEffect(() => {
    void myIdentities().then(setIdentities);
  }, []);
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  const leave = async (fn: () => Promise<Done>, text: string) => {
    setBusy(true);
    const res = await fn();
    setBusy(false);
    if (!res.ok) return notify(res.error);
    await reload();
    notify("warning" in res && typeof res.warning === "string" ? res.warning : text);
    void navigate({ to: "/" });
  };

  return (
    <section className="pl-section" aria-labelledby="account">
      <h2 id="account">{hasProfile ? "Your account" : "Your login"}</h2>
      <p className="pl-meta">
        Signed in as {me.name}, {me.email}.
      </p>
      <WaysToSignIn providers={identities} />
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
                  return notify(r.error);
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
      <div className="pl-danger-zone">
        <h3>Delete account</h3>
        <p className="pl-fine">
          Removes you and everything you wrote: your login, your messages and your assistant
          address.{" "}
          {!hasProfile
            ? ""
            : soleMember
              ? `It also deletes the dating profile ${appName()} keeps for you, with its pictures and videos, and its backup copy if there is one. Copies already saved by others may remain.`
              : `This removes your ${appName()} account. The shared profile stays with its owner and pauses here until they update it.`}
        </p>
        {confirm ? (
          <div className="pl-row">
            <button
              type="button"
              className="pl-btn pl-btn-danger pl-btn-sm"
              disabled={busy}
              onClick={() =>
                void leave(
                  () => deleteAccount(soleMember ? householdId : null),
                  "Your account is deleted.",
                )
              }
            >
              Yes, delete my account
            </button>
            <button
              type="button"
              className="pl-btn pl-btn-ghost pl-btn-sm"
              onClick={() => setConfirm(false)}
            >
              Keep it
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="pl-btn pl-btn-danger pl-btn-sm"
            onClick={() => setConfirm(true)}
          >
            Delete account
          </button>
        )}
      </div>
    </section>
  );
}
