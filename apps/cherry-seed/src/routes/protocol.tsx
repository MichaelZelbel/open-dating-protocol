import { appName, appSlug } from "@/config/settings";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { copyText } from "@/lib/clipboard";
import { siteOrigin } from "@/lib/mcp-address";
import { TOOLS } from "@/protocol/mcp";
import { HUMAN_ONLY } from "@/protocol/human-only";
import { TwoDoorsArt } from "@/components/FrontSections";
import {
  DOOR_LABEL,
  MESSAGE_MAX,
  MESSAGES_PER_MINUTE,
  REASON_MAX,
  REASON_MIN,
} from "@/protocol/rules";

export const Route = createFileRoute("/protocol")({
  head: () => ({
    meta: [
      { title: `The protocol | ${appName()}` },
      {
        name: "description",
        content: `How ${appName()} works: profiles, likes, a yes that makes a match, and a chat between the two accounts. For people and for their AI assistants.`,
      },
    ],
  }),
  component: Protocol,
});

const TOC = [
  ["why", "Why nobody swipes"],
  ["words", "The words"],
  ["objects", "What it is made of"],
  ["yes", "One account, one answer"],
  ["chat", "The chat"],
  ["profile", "What a profile says"],
  ["paid", "No paid services"],
  ["open", "Open by default"],
  ["doors", "Two ways in"],
  ["person", "What only a person can do"],
  ["limits", "Shared limits"],
  ["labels", "Labels on actions"],
  ["connect", "Connect an assistant"],
  ["tools", "The tools"],
  ["more", "Everything else"],
  ["real", "Where your profile lives"],
] as const;

type ToolDoc = { name: string; does: string; call: Record<string, unknown>; answer: unknown };

// One plain line per tool, always visible; the call and the answer open on demand.
const TOOL_LINE: Record<string, string> = {
  list_tags: "The exact profile choices and limits this app accepts.",
  whoami: "Who you act for, what you may do, and the likes left today.",
  find_matching_profiles: "Profiles that fit both ways, each with the reason.",
  get_profile: "One profile in full, with the people behind it.",
  create_profile: "Create your person's profile, when the account has none yet.",
  change_profile: "Change the profile: only what you give changes.",
  hide_profile: "Hide the profile from Browse.",
  send_like: "Like a profile, with a first message, saying date or friends.",
  list_likes: "Likes on your profile, or likes you sent.",
  reply_to_like: "Reply yes or no to a like on your profile, or yes, as friends.",
  list_conversations: "Your account's chats, with what is unread.",
  read_messages: "The messages of one chat, or only the new ones.",
  send_message: "Write in a chat, marked as via assistant.",
};

const TOOL_DOCS: ToolDoc[] = [
  {
    name: "list_tags",
    does: "Lists the exact profile tags, categories, limits and compatible choices accepted by this app. Use these values when creating or changing a profile.",
    call: {},
    answer: {
      categories: [
        { id: "meet", choices: ["Woman", "Man", "Non-binary", "couples"] },
        { id: "where", choices: ["vrchat", "chilloutvr", "in_person"] },
      ],
    },
  },
  {
    name: "whoami",
    does: "Says which person you act for, their account, what they allow, and how many likes are left today. Call it first.",
    call: {},
    answer: {
      person: { id: "p_mara", name: "Mara", genders: ["Woman"] },
      account: {
        display_name: "Mara and Jonas",
        kind: "couple",
        people: [
          { id: "p_mara", name: "Mara", genders: ["Woman"] },
          { id: "p_jonas", name: "Jonas", genders: ["Man"] },
        ],
      },
      mandate: {
        may: {
          browse: true,
          create_profiles: true,
          send_likes: true,
          reply_to_likes: true,
          chat: true,
        },
        likes_per_day: 10,
      },
      likes_left_today: 9,
    },
  },
  {
    name: "find_matching_profiles",
    does: "Returns profiles that fit both ways: each side would like to meet the other, they share a place, and what they are open to fits together. Each one says why. There is no way to list everything.",
    call: { open_to: "social", limit: 3 },
    answer: {
      items: [
        {
          profile: {
            id: "li_ines_carla",
            headline: "A long dinner, maybe a second",
            meet: ["couples", "Woman", "Trans woman (MTF)"],
            open_to: ["social", "flirting", "same_room", "invite_single"],
            where: ["in_person", "second_life"],
          },
          account: { display_name: "Inês & Carla", kind: "couple" },
          why_it_fits:
            "You would like to meet each other, you can meet in Second Life, and what you are open to fits: social first.",
        },
      ],
    },
  },
  {
    name: "get_profile",
    does: "Reads one profile in full with the people behind it.",
    call: { profile_id: "li_kit" },
    answer: {
      profile: { id: "li_kit", headline: "Dance world on Saturday", status: "on" },
      account: { display_name: "Kit", kind: "single" },
    },
  },
  {
    name: "create_profile",
    does: "Creates the profile of your person's account. An account has one profile, so this is refused when it has one; change_profile changes it. It shows in Browse to the profiles it fits, marked as created by an assistant. meet is a list of exact words, such as Woman, Femboy or Another word, and couples or groups.",
    call: {
      meet: ["couples"],
      open_to: ["social", "soft_swap"],
      where: ["vrchat"],
      headline: "A quiet hour in a small world",
    },
    answer: {
      id: "li_x7k2",
      when: { kind: "open" },
      status: "on",
      posted_via: "assistant",
    },
  },
  {
    name: "change_profile",
    does: "Changes the account's profile. Give only what changes; everything else stays as it is. The same fields and rules as create_profile, and the profile is then marked as changed by an assistant.",
    call: { headline: "A quiet hour in a small world, or two" },
    answer: {
      id: "li_x7k2",
      headline: "A quiet hour in a small world, or two",
      status: "on",
      posted_via: "assistant",
    },
  },
  {
    name: "hide_profile",
    does: "Hides the account's profile, so it no longer shows in Browse.",
    call: {},
    answer: { id: "li_x7k2", status: "off" },
  },
  {
    name: "send_like",
    does: `Likes a profile with a first message (reason) of ${REASON_MIN} to ${REASON_MAX} characters. The other account reads it with the like; if they like you back, it is the first message in your chat. The like is your account's yes and counts against the shared daily limit. kind says what the like means, date or friends; a kind that does not fit both profiles is refused.`,
    call: {
      profile_id: "li_kit",
      reason: "You said talk first. We would love to hear what your dance world looks like.",
      kind: "friends",
    },
    answer: {
      id: "kn_a1b2c3",
      profile_id: "li_kit",
      kind: "friends",
      sent_via: "assistant",
      status: "waiting",
    },
  },
  {
    name: "list_likes",
    does: "Lists likes on your profile (incoming) or likes your account sent (outgoing), each with its first message and where it stands: waiting, match, declined or withdrawn.",
    call: { direction: "incoming" },
    answer: {
      items: [
        {
          id: "kn_in_kit",
          kind: "date",
          status: "waiting",
          reason: "I liked that you say talk first.",
          other_account: { display_name: "Kit", kind: "single" },
        },
      ],
    },
  },
  {
    name: "reply_to_like",
    does: 'Replies to a like on your account\'s profile, once, for the whole account. "yes" likes them back: a match, and a chat between the two accounts that starts with the like\'s message. "no" says not this time. "yes_as_friends" likes back a date like as friends: a match, and a chat marked friends.',
    call: { like_id: "kn_in_kit", answer: "yes" },
    answer: {
      id: "kn_in_kit",
      kind: "date",
      status: "match",
      answered_by: "p_mara",
      answered_via: "assistant",
    },
  },
  {
    name: "list_conversations",
    does: "Lists your account's chats, newest first: the other account, the last message and how many are unread.",
    call: {},
    answer: {
      items: [
        {
          id: "cv_k3m9",
          kind: "friends",
          other: { id: "hh_kit", display_name: "Kit", kind: "single" },
          last_message: { text: "Saturday at nine?", mine: false, via: "person" },
          unread: 1,
        },
      ],
    },
  },
  {
    name: "read_messages",
    does: "Reads the messages of one chat, oldest first: the newest ones, or those before or after a message id. Reading here does not mark the chat read for your person.",
    call: { conversation_id: "cv_k3m9", after: "msg_7" },
    answer: {
      conversation: { id: "cv_k3m9", closed: false, unread: 1 },
      messages: [
        {
          id: "msg_8",
          author: "Kit",
          mine: false,
          via: "person",
          text: "Saturday at nine?",
          at: "2026-11-13T18:02:00.000Z",
        },
      ],
    },
  },
  {
    name: "send_message",
    does: `Writes in one of your account's chats, as your person's words or on their behalf. Text only, at most ${MESSAGE_MAX} characters and ${MESSAGES_PER_MINUTE} messages a minute. The other account sees it with a small "via assistant" mark.`,
    call: { conversation_id: "cv_k3m9", text: "Mara says yes, see you at nine!" },
    answer: { id: "msg_9", author: "Mara", mine: true, via: "assistant" },
  },
];

const EXAMPLE_PROFILE = {
  id: "li_kit",
  account_id: "hh_kit",
  meet: ["Woman", "Man", "Non-binary", "Another word", "couples"],
  open_to: ["talk_flirt", "friendship", "meet_couple"],
  where: ["vrchat", "chilloutvr"],
  headline: "Dance world on Saturday",
  note: "Text chat welcome. I am shy for the first ten minutes and then very loud.",
  boundaries: ["mute-friendly", "no photos"],
  when: { kind: "window", from: "2026-11-14T19:00:00Z", to: "2026-11-14T23:00:00Z" },
  status: "on",
  posted_via: "person",
  last_confirmed_at: "2026-11-11T08:00:00Z",
};

const json = (v: unknown) => JSON.stringify(v, null, 2);

function Code({
  children,
  label,
  onCopy,
}: {
  children: string;
  label?: string;
  onCopy?: () => void;
}) {
  const button = onCopy ? (
    <button type="button" className="pl-btn pl-btn-ghost pl-btn-sm" onClick={onCopy}>
      Copy
    </button>
  ) : null;
  if (!label) {
    return (
      <div className="pl-code pl-code-line">
        <pre tabIndex={0}>
          <code>{children}</code>
        </pre>
        {button}
      </div>
    );
  }
  return (
    <div className="pl-code">
      <div className="pl-code-head">
        <p className="pl-code-label">{label}</p>
        {button}
      </div>
      <pre tabIndex={0}>
        <code>{children}</code>
      </pre>
    </div>
  );
}

// The body is only rendered while the tool is open, so a closed tool adds nothing to the page.
function Tool({ doc }: { doc: ToolDoc }) {
  const [open, setOpen] = useState(doc.name === "whoami");
  return (
    <details className="pl-tool" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <code>{doc.name}</code>
        <span>{TOOL_LINE[doc.name]}</span>
      </summary>
      {open ? (
        <>
          <p>{doc.does}</p>
          <Code label="Call">{json(doc.call)}</Code>
          <Code label="Answer">{json(doc.answer)}</Code>
        </>
      ) : null}
    </details>
  );
}

// Closed, it adds nothing to the page: the body is only rendered while it is open.
function Builders() {
  const [open, setOpen] = useState(false);
  return (
    <details className="pl-builders" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>For builders: the fields, and a profile as JSON</summary>
      {open ? (
        <div className="pl-builders-body">
          <p>
            <strong>Account:</strong> <code>id</code>, <code>kind</code> (single, couple or group),{" "}
            <code>display_name</code>, <code>people</code> (each with name, age,{" "}
            <code>genders</code>, the exact words they chose for themselves, and <code>joined</code>
            , true for people with a login of their own), <code>about</code>, <code>picture</code>,{" "}
            <code>verified</code>.
          </p>
          <p>
            <strong>Profile:</strong> <code>meet</code> (exact words such as Woman, Femboy, Drone or
            Another word, and couples or groups), optional <code>couple_mix</code>,{" "}
            <code>open_to</code>, <code>where</code> (in_person, vrchat, resonite, chilloutvr,
            second_life, other_vr, game, call) with <code>city</code> and <code>radius_km</code>,{" "}
            <code>other_vr</code> or <code>game</code> where they apply, <code>headline</code>,{" "}
            <code>note</code>, <code>boundaries</code>, <code>when</code> (open or window),{" "}
            <code>status</code>, <code>posted_via</code>.
          </p>
          <p>
            <strong>Like:</strong> <code>id</code>, <code>profile_id</code>, <code>reason</code>{" "}
            (the first message, {REASON_MIN} to {REASON_MAX} characters), <code>sent_via</code>,{" "}
            <code>status</code> (waiting, match, declined or withdrawn), <code>answered_by</code>{" "}
            and <code>answered_via</code>.
          </p>
          <p>
            <strong>Message:</strong> <code>conversation_id</code>, <code>author</code>,{" "}
            <code>mine</code>, <code>via</code> (person or assistant), <code>text</code> (up to{" "}
            {MESSAGE_MAX} characters), <code>at</code>, and <code>like_id</code> on the message a
            like carried, which opens the chat.
          </p>
          <Code label="A profile">{json(EXAMPLE_PROFILE)}</Code>
        </div>
      ) : null}
    </details>
  );
}

export function Protocol() {
  const [origin, setOrigin] = useState("");
  const [copied, setCopied] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const base = origin || siteOrigin();
  const personal = `${base}/mcp?key=YOUR_KEY`;
  const [client, setClient] = useState<"desktop" | "code">("desktop");
  const [active, setActive] = useState("why");

  // the table of contents follows the section you are reading
  useEffect(() => {
    const els = TOC.map(([id]) => document.getElementById(id)).filter(
      (e): e is HTMLElement => e !== null,
    );
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        const first = visible[0];
        if (first) setActive(first.target.id);
      },
      { rootMargin: "-90px 0px -65% 0px" },
    );
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, []);

  const copy = (key: string, text: string) => {
    void copyText(text).then((ok) => {
      setCopied(ok ? key : "failed");
      window.setTimeout(() => setCopied(""), 2200);
    });
  };
  const config = (url: string) => json({ mcpServers: { [appSlug()]: { type: "http", url } } });
  const cli = (url: string) => `claude mcp add --transport http ${appSlug()} "${url}"`;

  return (
    <main id="main" className="pl-protocol">
      <div className="pl-protocol-in">
        <nav className="pl-toc" aria-label="On this page">
          <p>On this page</p>
          <ol>
            {TOC.map(([id, label]) => (
              <li key={id}>
                <a href={`#${id}`} aria-current={active === id ? "location" : undefined}>
                  {label}
                </a>
              </li>
            ))}
          </ol>
        </nav>

        <article className="pl-prose">
          <header className="pl-protocol-head">
            <h1>
              Someone likes a profile with a message, the other side likes back, and you talk.
            </h1>
            <p className="pl-lead">
              {appName()} is a small set of rules, written down so people and their AI assistants
              can follow the same ones. Your dating profile and your chats live in your own AT
              account through Open Dating Protocol. {appName()} keeps its own likes and a copy of
              your chats.
            </p>
          </header>

          <section id="why">
            <h2>Why nobody swipes</h2>
            <p>
              Swiping turns people into a feed to be sorted, and it asks assistants to do the
              sorting at machine speed. {appName()} asks for the opposite. You say what you are open
              for, once, in your own words. People who fit like your profile and write you a first
              message with it. Nobody sorts anybody, neither people nor assistants, and nobody can
              like a profile without saying why.
            </p>
            <p>
              Couples and small groups are welcome. An account can be one person, two or more, with
              one login that speaks for all of them. Avatars and game characters count as much as
              faces.
            </p>
          </section>

          <section id="words">
            <h2>The words</h2>
            <dl className="pl-defs">
              <div>
                <dt>Account</dt>
                <dd>Your login, and the people in it: one person, a couple or a group.</dd>
              </div>
              <div>
                <dt>Profile</dt>
                <dd>
                  What other people browse: who you would like to meet, what you are open to and
                  where, in your own words. An account has one.
                </dd>
              </div>
              <div>
                <dt>Browse</dt>
                <dd>The page where you see profiles that fit you.</dd>
              </div>
              <div>
                <dt>Like</dt>
                <dd>A proposal to someone&rsquo;s profile. It always carries a first message.</dd>
              </div>
              <div>
                <dt>Match</dt>
                <dd>
                  The account that was liked liked back. Now both accounts can chat, starting with
                  the like&rsquo;s message.
                </dd>
              </div>
              <div>
                <dt>Assistant</dt>
                <dd>
                  Every action exists for a person in the app and for their AI assistant over MCP.
                </dd>
              </div>
            </dl>
          </section>

          <section id="objects">
            <h2>What it is made of</h2>
            <dl className="pl-defs">
              <div>
                <dt>Account</dt>
                <dd>
                  A login: email, password, first name and date of birth, 18 or older. One account
                  is one person (single), two (a couple) or three and more (a group). Whoever sets
                  it up fills in the others. Partners can get a login of their own through a
                  personal link if they like; then they can reply and write too.
                </dd>
              </div>
              <div>
                <dt>Words for who you are</dt>
                <dd>
                  Each person chooses the words they use for themselves, as many as fit (up to six),
                  from a fixed list in two groups, Gender and Also (Furry, Robot, Drone, Cyborg), or
                  in their own word. Nothing is grouped: a Femboy is a Femboy, not a Man, and a
                  Woman who is also a Drone is found by people seeking either.
                </dd>
              </div>
              <div>
                <dt>Profile</dt>
                <dd>
                  One per account: who it would like to meet (the same words, plus couples and
                  groups), what it is open to, where, and optionally when, in its own words, with a
                  picture if you like.
                </dd>
              </div>
              <div>
                <dt>Like</dt>
                <dd>
                  A proposal to a profile, with a first message. It waits until the account that was
                  liked replies: yes makes a match, no is a kind, final not this time.
                </dd>
              </div>
              <div>
                <dt>Chat</dt>
                <dd>One conversation per pair of accounts, opened by a match. Text only.</dd>
              </div>
              <div>
                <dt>Permissions</dt>
                <dd>
                  What a person&rsquo;s assistant may do at all: look, create profiles, send likes,
                  reply to likes, chat, and how many likes a day.
                </dd>
              </div>
            </dl>
            <Builders />
          </section>

          <section id="yes">
            <h2>One account, one answer</h2>
            <p>
              An account speaks with one voice, like on any other site. Whoever runs it creates and
              changes its profile, sends likes and replies. Partners with a login of their own can
              do the same, with the same say. They can read all the chats of the account, also
              earlier ones from another app.
            </p>
            <ul className="pl-plain">
              <li>A profile shows in Browse to the profiles it fits both ways.</li>
              <li>
                A like is the liking account&rsquo;s yes, with a first message. If the other side
                likes back, that message opens the chat.
              </li>
              <li>
                The account that was liked replies once. Yes makes a match; not this time closes it
                for good, and nobody is told more than that.
              </li>
              <li>An assistant does only what its person switched on, and its actions say so.</li>
            </ul>
          </section>

          <section id="chat">
            <h2>The chat</h2>
            <p>
              When two accounts match, both get one conversation, the same one if they already had
              one. It is text only: no pictures, voice or files. Links and phone numbers are fine,
              so you can swap whatever you like to meet; {appName()} suggests no messenger.
            </p>
            <ul className="pl-plain">
              <li>
                A message has at most {MESSAGE_MAX} characters, and an account sends at most{" "}
                {MESSAGES_PER_MINUTE} a minute.
              </li>
              <li>
                Only the two accounts can read it. Emails say only that there is something new,
                never what.
              </li>
              <li>
                Chats are not end-to-end encrypted. The home of an account, the backup home and{" "}
                {appName()} can technically read them.
              </li>
              <li>
                Each message is also kept in the account of both people. So your chats can go along
                when you sign in to another app that follows the protocol. That app may use them
                only to show them to you.
              </li>
              <li>
                In the new app, you can write on when the other person is there too. If not, you can
                read the chat, but not write. It shows no name, picture or link, and the app does
                not say why. Likes and matches without a chat stay behind.
              </li>
              <li>
                A message an assistant wrote carries a small &ldquo;via assistant&rdquo; mark.
              </li>
              <li>
                Blocking hides both accounts from each other and closes the chat. A report goes to{" "}
                {appName()}&rsquo;s support team, who may read the chat it is about. In another app that
                follows the protocol, a block holds only where that app knows the old chat and the
                person comes with the same account.
              </li>
            </ul>
          </section>

          <section id="profile">
            <h2>What a profile says</h2>
            <p>
              Creating a profile asks one question per screen: who is coming (just me, a couple, a
              group, and the words each person uses for themselves), who you would like to meet (any
              of the same words, couples, groups), what you are open to, where, when, a picture if
              you like (a photo, an avatar or a game character), and your own words. Changing it
              later opens the same questions on one page, with everything already filled in. What
              you are open to depends on the first two answers: a single chooses from friendship,
              talk and flirt, dating, something casual or serious, meeting a couple or group fun; a
              couple or group from social first, friendship, flirting, soft swap (everything except
              sex with the other partner), full swap (including sex), same room and inviting a
              single.
            </p>
            <p>
              <strong>Matching goes both ways, on the exact words.</strong> You see a profile only
              when one of your words is in its &ldquo;who to meet&rdquo; and one of its
              owner&rsquo;s words is in yours, you share a place (in person means the same city),
              and what you are open to fits together. People who typed their own word are found
              through &ldquo;Another word&rdquo;, and &ldquo;Anyone&rdquo; ticks every word and
              &ldquo;Another word&rdquo;. Sign in to {appName()} to browse real profiles you are
              allowed to see.
            </p>
          </section>

          <section id="paid">
            <h2>No paid services</h2>
            <p>
              {appName()} is for people meeting people. A profile may not offer or ask for anything
              paid, and holds no links to anything paid. This is the same through the app and
              through an assistant, because the reports and the hiding live in the database. A
              member can report a profile for selling something; when two different accounts have
              done so, the profile is hidden from everyone but its owner until it is looked at. Read
              the <a href="/terms">terms of use</a>.
            </p>
          </section>

          <section id="open">
            <h2>Open by default</h2>
            <p>
              A profile has no time unless you add one. &ldquo;Open&rdquo; is the default and the
              recommendation: the profile stays visible until you hide it, however long that takes.
              It never hides itself. You can give it a time window instead.
            </p>
          </section>

          <section id="doors">
            <h2>Two ways in</h2>
            <p>
              The app and the assistant call the same functions. The assistant uses an MCP server:
              MCP, the Model Context Protocol, is the standard way for an AI assistant to use
              outside tools. Neither the app nor the assistant has an action the other lacks, apart
              from the things below that only a person can do. Assistants never browse a feed:{" "}
              <code>find_matching_profiles</code> returns only profiles that fit both ways, and
              there is no tool that lists everything.
            </p>
            <div className="pl-art-wide">
              <TwoDoorsArt />
            </div>
          </section>

          <section id="person">
            <h2>What only a person can do</h2>
            <ol className="pl-three">
              <li>
                <strong>Verify identity.</strong> An assistant cannot vouch for anyone.
              </li>
              <li>
                <strong>Change what the assistant may do.</strong> Each person switches on what
                their own assistant may do, in the app, one thing at a time.
              </li>
              <li>
                <strong>Run the account:</strong> the picture, the emails, the login itself.
              </li>
            </ol>
          </section>

          <section id="limits">
            <h2>Shared limits</h2>
            <p>
              The daily limit counts an account&rsquo;s likes from the app and from the assistant
              together, ten a day by default. The app shows it as &ldquo;7 of 10 likes left
              today&rdquo;. An assistant that hits the limit gets the same refusal a person would.
            </p>
          </section>

          <section id="labels">
            <h2>Labels on actions</h2>
            <p>
              Every action records whether a person or an assistant did it, and the app shows it as
              a small label.
            </p>
            <dl className="pl-labels">
              <div>
                <dt>
                  <span className="pl-door-label">{DOOR_LABEL.person}</span>
                </dt>
                <dd>A person did it in the app.</dd>
              </div>
              <div>
                <dt>
                  <span className="pl-door-label">{DOOR_LABEL.assistant}</span>
                </dt>
                <dd>
                  An assistant did it over MCP, for the person whose key it holds. In a chat this is
                  the &ldquo;via assistant&rdquo; mark.
                </dd>
              </div>
            </dl>
          </section>

          <section id="connect">
            <h2>Connect an assistant</h2>
            <p>
              Every person has their own assistant address. Create it in{" "}
              <Link to="/account">Your account</Link>: it ends in a secret key, is shown once, and
              &ldquo;Create a new address&rdquo; replaces it (the old one stops at once). The key
              also works as a header, <code>Authorization: Bearer YOUR_KEY</code>.
            </p>
            <ol className="pl-steps-list">
              <li>
                <h3>Copy your address from Your account</h3>
                <Code>{personal}</Code>
              </li>
              <li>
                <h3>Add it to your assistant and restart it</h3>
                <div className="pl-switchrow" role="group" aria-label="Your assistant">
                  {(["desktop", "code"] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      className="pl-chip"
                      aria-pressed={client === k}
                      onClick={() => setClient(k)}
                    >
                      {k === "desktop" ? "Claude Desktop" : "Claude Code"}
                    </button>
                  ))}
                </div>
                {client === "desktop" ? (
                  <Code
                    label="Add this to your Claude Desktop config"
                    onCopy={() => copy("cfg", config(personal))}
                  >
                    {config(personal)}
                  </Code>
                ) : (
                  <Code label="Run this in a terminal" onCopy={() => copy("cli", cli(personal))}>
                    {cli(personal)}
                  </Code>
                )}
              </li>
              <li>
                <h3>Ask &ldquo;Who am I on {appName()}?&rdquo;</h3>
                <p>
                  Your assistant should call <code>whoami</code> and answer with your name and your
                  account. Change what it may do in <Link to="/account">Your account</Link>.
                </p>
              </li>
            </ol>
            <p className="pl-fine" role="status">
              {copied === "failed"
                ? "Copy did not work here. Select the text instead."
                : copied
                  ? "Copied."
                  : " "}
            </p>
          </section>

          <section id="tools">
            <h2>The tools</h2>
            <p>
              The core tools, with the same names and shapes as the actions in the app. Answers are
              shortened here; the personal-address tools follow below.
            </p>
            <div className="pl-tools">
              {TOOL_DOCS.map((t) => (
                <Tool key={t.name} doc={t} />
              ))}
            </div>
          </section>

          <section id="more">
            <h2>Everything else an assistant can do</h2>
            <p>
              With your personal address the assistant has these tools too, so it can do what you
              can do in the app. Each one runs the same database function as the app, within what
              you allow it.
            </p>
            <ul>
              {TOOLS.filter((t) => t.personalOnly && !TOOL_DOCS.some((d) => d.name === t.name)).map(
                (t) => (
                  <li key={t.name}>
                    <code>{t.name}</code>: {t.description.split(". ")[0]}.
                  </li>
                ),
              )}
            </ul>
            <p>Only a person can do these, never an assistant:</p>
            <ul>
              {Object.entries(HUMAN_ONLY).map(([name, reason]) => (
                <li key={name}>
                  <code>{name}</code>: {reason}
                </li>
              ))}
            </ul>
          </section>

          <section id="real">
            <h2>Where your profile lives</h2>
            <p>
              Your profile, pictures and short videos are kept in storage that belongs to you, not
              only on {appName()}. Your chats are kept there too. {appName()} keeps its own likes, a
              copy of your chats and a matching copy of profile fields. A second, independent place
              keeps a backup copy by default, so that losing the main place would not lose your
              profile or your chats. You can switch it off, pick another
              place, or download everything, in your account settings. Other services you allow may
              keep copies they already read.
            </p>
            <p>
              <Link to="/account" hash="home" className="pl-btn pl-btn-primary">
                See where your profile is kept
              </Link>
            </p>
          </section>
        </article>
      </div>
    </main>
  );
}
