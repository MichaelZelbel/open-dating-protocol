import { appName } from "@/config/settings";
import { Link } from "@tanstack/react-router";
import { Flame, HeartHandshake, MapPin, MessageCircleHeart } from "lucide-react";
import { useMemo } from "react";
import { settings } from "@/config/settings";
import { createDemoState } from "@/protocol/demo-data";
import type { Household, Knock } from "@/protocol/types";
import { KnockStatus } from "./KnockStatus";

// ---- 2. Every kind of together ----------------------------------------------------------------

const KINDS = [
  "Singles",
  "Couples",
  "Groups of three or more",
  "Every gender",
  "Every orientation",
  "Relationships in VR",
  "VR marriages",
  "Something serious",
  "Something playful",
];

export function Together() {
  return (
    <section className="pl-together" aria-labelledby="together-h">
      <div className="pl-wrap pl-together-grid">
        <div className="pl-together-copy">
          <h2 id="together-h" className="pl-gradient-text">
            Every kind of together
          </h2>
          <p>
            Single, a couple or a few friends. Dating, flirting, friendship first, something serious
            or something playful. A relationship in VR, or a VR marriage.
          </p>
          <p>
            You only meet people who want the same kind of relationship as you. So nobody has to
            explain themselves, and nobody has to put anybody else down.
          </p>
        </div>
        <ul className="pl-kinds" aria-label="Who is welcome">
          {KINDS.map((k) => (
            <li key={k}>{k}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}

// ---- 3. How it works: the protocol in four steps ----------------------------------------------

const STEPS = [
  {
    icon: Flame,
    title: "Create your profile",
    text: "Say who you are, who you would like to meet and what you are open for, one question at a time. It stays on until you turn it off.",
  },
  {
    icon: MessageCircleHeart,
    title: "Someone likes your profile",
    text: "People who fit send you a like with a short message, written to you and not to a crowd. You read it. Nobody swipes.",
  },
  {
    icon: HeartHandshake,
    title: "You say yes",
    text: "You read who liked and why, and answer once. A no is a kind, final not this time. A yes is a match and starts a chat.",
  },
  {
    icon: MapPin,
    title: "Chat, then meet where you like",
    text: "Once you match, you write to each other here, and swap whatever you like. Then meet in person, in VR, in a game or on a call.",
  },
];

export function Steps() {
  return (
    <section className="pl-steps" aria-labelledby="steps-h">
      <div className="pl-wrap">
        <div className="pl-section-intro pl-center">
          <h2 id="steps-h" className="pl-gradient-text">
            How {appName()} works
          </h2>
          <p>Four steps, and nobody swipes.</p>
        </div>
        <ol className="pl-stepcards">
          {STEPS.map((s, i) => (
            <li key={s.title} className="pl-stepcard">
              <span className="pl-stepcard-icon" aria-hidden="true">
                <s.icon size={30} strokeWidth={2} />
              </span>
              <h3>
                <span className="pl-sr">Step {i + 1}: </span>
                {s.title}
              </h3>
              <p>{s.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

// ---- 4. Who is here: the example profiles ---------------------------------------------------

const PEOPLE: { id: string; img: string; who: string; caption: string }[] = [
  {
    id: "mara",
    img: "mara-jonas",
    who: "Mara and Jonas, a couple",
    caption: "Mara & Jonas, a couple, Hamburg and VRChat",
  },
  {
    id: "kit",
    img: "kit",
    who: "Kit, a fox-eared avatar",
    caption: "Kit, they/them, VRChat and ChilloutVR",
  },
  { id: "sol", img: "sol", who: "Sol", caption: "Sol, Berlin and Discord voice" },
  {
    id: "rook",
    img: "rook-wren",
    who: "Rook and Wren, fantasy game characters",
    caption: "Rook & Wren, a couple, fantasy MMO",
  },
  {
    id: "juniper",
    img: "juniper",
    who: "Juniper, a wolf avatar",
    caption: "Juniper, a wolf in VRChat",
  },
  { id: "theo", img: "theo", who: "Theo", caption: "Theo, Vienna and Resonite" },
  {
    id: "ines",
    img: "ines-carla",
    who: "Inês and Carla, a couple",
    caption: "Inês & Carla, a couple, Lisbon",
  },
  {
    id: "nyx",
    img: "nyx",
    who: "Nyx, a space game pilot",
    caption: "Nyx, freight pilot in a space game",
  },
  {
    id: "marlowe",
    img: "marlowe",
    who: "Marlowe, a friendly robot avatar",
    caption: "Marlowe, a robot in Resonite",
  },
  {
    id: "ade",
    img: "ade-lina-mo",
    who: "Ade, Lina and Mo, three friends",
    caption: "Ade, Lina & Mo, three people, Amsterdam",
  },
];

export function WhoIsHere() {
  return (
    <section className="pl-who" aria-labelledby="who-h">
      <div className="pl-wrap">
        <div className="pl-section-intro pl-center">
          <h2 id="who-h" className="pl-gradient-text">
            Who is here
          </h2>
          <p>
            These are fictional samples, made up so you can see how it looks. Couples, singles,
            three friends, a wolf, a robot, a freighter pilot: faces, avatars and game characters
            all count the same.
          </p>
        </div>
        <ul className="pl-faces">
          {PEOPLE.map((p) => (
            <li key={p.id}>
              <figure className="pl-face">
                <img
                  src={`/images/people/${p.img}.webp`}
                  width={800}
                  height={800}
                  alt={`${p.who} (fictional)`}
                  loading="lazy"
                  decoding="async"
                />
                <figcaption>
                  <span className="pl-tag pl-tag-example">Fictional sample</span>
                  <span>{p.caption}</span>
                </figcaption>
              </figure>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

// ---- 5. A couple is one profile ---------------------------------------------------------------

/** The example knock the section shows, or null: an app that ships no example profiles has none. */
function useDemoKnock(): { knock: Knock; theirs: Household } | null {
  return useMemo(() => {
    const s = createDemoState(new Date(0));
    const base = s.knocks.find((k) => k.id === "kn_in_mara");
    const theirs = s.households.find((h) => h.id === "hh_sam_alex");
    if (!base || !theirs) return null;
    return {
      knock: { ...base, status: "door_open", answered_by: "p_alex", answered_via: "person" },
      theirs,
    };
  }, []);
}

export function Couples() {
  const example = useDemoKnock();
  if (!example) return null;
  const { knock, theirs } = example;
  return (
    <section className="pl-couples" aria-labelledby="couples-h">
      <div className="pl-wrap pl-couples-grid">
        <div className="pl-couples-copy">
          <h2 id="couples-h" className="pl-gradient-text">
            A couple is one profile, not a plus-one
          </h2>
          <p>
            A profile is you alone, the two of you, or a few of you together. Whoever sets it up
            says who is in it and does the talking for everyone, like on any other site. Partners
            can get a login of their own if they like, and then they can answer and write too.
          </p>
          <p>
            Here Mara &amp; Jonas liked Sam &amp; Alex&rsquo;s profile. Alex read why, said yes for
            the two of them, and it was a match: now both couples can write to each other.
          </p>
        </div>
        <div className="pl-couples-panel">
          <KnockStatus knock={knock} incoming={false} theirs={theirs} chatLink={false} />
        </div>
      </div>
    </section>
  );
}

// ---- 6. Your assistant, if you want one --------------------------------------------------------

// Two doors into the same household: one for the person, one for their assistant. Drawn in the
// brand colours; used on the protocol page.
export function TwoDoorsArt() {
  const door = (x: number, label: string, tone: "rose" | "violet", plateW: number) => (
    <g className={`pl-td-door pl-td-${tone}`}>
      <path
        className="pl-td-frame"
        d={`M${x} 330V170a70 70 0 0 1 140 0v160z`}
        strokeWidth="6"
        strokeLinejoin="round"
      />
      <path className="pl-td-leaf" d={`M${x + 12} 330V172a58 58 0 0 1 116 0v158z`} />
      <rect className="pl-td-panel" x={x + 30} y="190" width="80" height="44" rx="8" />
      <rect className="pl-td-panel" x={x + 30} y="248" width="80" height="62" rx="8" />
      <circle className="pl-td-knob" cx={x + 112} cy="262" r="6" />
      <rect
        className="pl-td-plate"
        x={x + 70 - plateW / 2}
        y="58"
        width={plateW}
        height="40"
        rx="20"
      />
      <text x={x + 70} y="84" textAnchor="middle" className="pl-svg-label">
        {label}
      </text>
    </g>
  );
  return (
    <svg
      className="pl-twodoors-art"
      viewBox="0 0 640 360"
      role="img"
      aria-label="Two ways into the same account, side by side. One is labelled You, the other Your assistant. A heart glows between them."
    >
      <rect className="pl-td-ground" x="40" y="330" width="560" height="10" rx="5" />
      {door(110, "You", "rose", 96)}
      {door(390, "Your assistant", "violet", 180)}
      <path
        className="pl-td-heart"
        d="M320 268s-34-20-34-44a18 18 0 0 1 34-9 18 18 0 0 1 34 9c0 24-34 44-34 44z"
      />
    </svg>
  );
}

export function Assistant() {
  return (
    <section className="pl-assistant" aria-labelledby="assistant-h">
      <div className="pl-wrap pl-assistant-grid">
        <img
          className="pl-assistant-figure"
          src={settings().assistantFigure.src}
          width={716}
          height={783}
          alt={settings().assistantFigure.alt}
          loading="lazy"
          decoding="async"
        />
        <div className="pl-assistant-copy">
          <h2 id="assistant-h" className="pl-gradient-text">
            Your assistant can help, if you like
          </h2>
          <p>
            You use {appName()} like any other site. If you also have an AI assistant, it can act
            for you through its own connection: the same actions, the same daily limit. It never
            browses a feed. It only sees profiles that fit you.
          </p>
          <p>
            It does only what you allowed, one switch at a time: looking for profiles, writing them,
            sending likes, answering likes, and passing on messages in your chats. Anything it
            writes is marked, so the other side knows.
          </p>
          <p>
            <Link to="/protocol" className="pl-textlink">
              How it works for assistants
            </Link>
          </p>
        </div>
      </div>
    </section>
  );
}

// ---- 7. Where people meet ---------------------------------------------------------------------

const PLACES = [
  "In person",
  "VRChat",
  "Resonite",
  "ChilloutVR",
  "Second Life",
  "Games and game worlds",
  "Voice or video call",
];

export function Places() {
  return (
    <section className="pl-places" aria-labelledby="places-h">
      <div className="pl-wrap pl-center">
        <h2 id="places-h" className="pl-gradient-text">
          Wherever you like to meet
        </h2>
        <p className="pl-places-lede">
          Over coffee, in a social VR world, inside a game, on a voice call. Each person sets their
          own places, and a profile says which of them it is open to.
        </p>
        <ul className="pl-kinds pl-kinds-center">
          {PLACES.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}

// ---- 8. Final call ----------------------------------------------------------------------------

export function FinalCall() {
  return (
    <section className="pl-final" aria-labelledby="final-h">
      <div className="pl-wrap pl-final-in">
        <img
          className="pl-final-figure"
          src={settings().finalFigure.src}
          width={716}
          height={783}
          alt={settings().finalFigure.alt}
          loading="lazy"
          decoding="async"
        />
        <div className="pl-final-panel">
          <h2 id="final-h" className="pl-gradient-text">
            Say what kind of together you want
          </h2>
          <p>It takes a minute. A profile is open by default, so there is no time to pick.</p>
          <Link to="/profile/new" className="pl-btn pl-btn-primary pl-btn-xl">
            Create your profile
          </Link>
        </div>
      </div>
    </section>
  );
}
