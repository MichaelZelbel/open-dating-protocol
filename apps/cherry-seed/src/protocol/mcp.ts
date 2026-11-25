// The assistant door: a small hand-written MCP server (Streamable HTTP, JSON responses).
// Without a key it is an anonymous demo session in memory, acting for Sam of Sam & Alex, and its
// tools run the functions in ops.ts with door = "assistant". With a personal key the server passes
// `call`, which runs each tool on the real street in the database (src/lib/cherishly/mcp-key.ts),
// through the same database functions the app uses, so the limits and rules are the same.
import { appName, settings } from "@/config/settings";
import { MASSAGE_TANTRA_NOTE, isPlain } from "./matching";
import {
  answerKnock,
  editLight,
  findMatchingLights,
  getLight,
  listConversations,
  listKnocks,
  readMessages,
  sendKnock,
  sendMessage,
  householdOfPerson,
  profileOf,
  turnOffLight,
  turnOnLight,
  whoami,
  type Ctx,
} from "./ops";
import { DEMO_PERSON_ID } from "./demo-data";
import { ProtocolError } from "./rules";
import { MemoryStore } from "./store";
import { plainText } from "../lib/plain";
import { extensionTools } from "@/extensions/registry";
import { inCommon, TAG_CATEGORIES, TAG_LIMITS, TAGS } from "./tags";
import type { CoupleMix, LikeKind, Light, LightWhen, Meet, OpenTo, Place, State } from "./types";
import type { LightInput } from "./ops";

export const PROTOCOL_VERSION = "2025-06-18";
const SUPPORTED = [PROTOCOL_VERSION, "2025-03-26", "2024-11-05"];

const NO_PAID = `${appName()} is for meeting people: a profile may not offer or ask for anything paid (paid sex, massage for money, escorting, coaching, sessions, paid events, paid content, shops, referral codes, money or gifts for meeting), and holds no links to anything paid. Members can report a profile for it, and a profile reported by two accounts is hidden until it is looked at.${settings().siteUrl ? ` Terms: ${settings().siteUrl}/terms.` : ""}`;
const DEMO = `${appName()} is in alpha: the profiles marked Example are fictional, and its data may be wiped.`;

const CORE = [
  `${appName()} is a dating service where nobody swipes. A person has an account, which is one person, a couple or a group. The account has one profile (who it would like to meet, what it is open to and where). Another account likes a profile and writes a first message with the like. When the account that was liked likes them back, the two accounts match and can write to each other in a private text chat, which starts with that first message.`,
  "You act for the person whose key you hold, for their whole account, with the same functions and limits as the app and only within what that person allowed you. You never browse a feed: find_matching_profiles returns only profiles that fit both ways.",
  "Only a person can change what you may do. If a tool refuses because you are not allowed, tell your person and let them change it in the app, under Your account. In a chat, write as your person's helper and pass on their words; every message you send is shown with a small 'via assistant' mark.",
];

// With a personal key the assistant works on the real Cherishly for one person; without one it gets
// a private in-memory demo session that nothing else can see.
export function instructionsFor(personal: boolean, plain = false): string {
  const where = personal
    ? "You are connected with your person's own address: the same profiles they see in the app, so what you do appears there, and what they do appears here."
    : "You are NOT connected to a person: this is a private in-memory demo session, acting for Sam of the fictional couple Sam & Alex. To act for a real person, connect with the personal address from Your account in the app, which ends in ?key=...";
  const core = plain
    ? CORE.map((c) => c.replace(" is a dating service where", " is a service where"))
    : CORE;
  return [...core, where, DEMO].join(" ");
}

export { isPlain };

// Descriptions of the like tools where no date like exists, and the sentences that name dating,
// sex or intimacy elsewhere.
const PLAIN_LIKE_DESCRIPTIONS: Record<string, string> = {
  send_like: `Like a profile, with a first message ("reason", 20 to 280 characters, in your person's voice). The other account reads the message with the like; if they like your account back, it is the first message in your chat. The like is your account's yes, marked as sent by an assistant, and counts against the shared daily limit. It needs both profiles open to friendship (a couple or group: friendship or social). Needs the "send likes" permission. ${DEMO}`,
  list_likes: `List likes, each with the first message it carried ("reason"): "incoming" are likes on your account's profile, "outgoing" are likes your account sent. Each has a status: waiting, match (they liked back; there is a chat now), declined or withdrawn. ${DEMO}`,
  reply_to_like: `Reply to a like on your account's profile, once, for the whole account: "yes" likes them back, makes a match and opens a private chat between the two accounts, which starts with the like's message; "no" says not this time. Only likes your account received can be replied to. Needs the "reply to likes" permission. ${DEMO}`,
  list_conversations: `List your account's chats: one per match, newest first, each with the other account, the last message and how many are unread. Needs the "chat" permission. ${DEMO}`,
};
const withoutIntimateWords = (text: string) =>
  text
    .replace("paid sex, massage for money, ", "")
    .replace(/ ?A profile's boundaries may not hold both "Clothed" and "Nude is fine"\./, "")
    .replace(
      "ordinary tags, intimate settings and listing fields",
      "ordinary tags and listing fields",
    );

export const INSTRUCTIONS = instructionsFor(false);

const place = {
  type: "string",
  enum: [
    "in_person",
    "vrchat",
    "resonite",
    "chilloutvr",
    "second_life",
    "other_vr",
    "game",
    "call",
  ],
};
const meet = { type: "string" };
const mix = { type: "string", enum: ["woman_man", "two_women", "two_men"] };
const openTo = {
  type: "string",
  enum: [
    "friendship",
    "talk_flirt",
    "dating",
    "casual",
    "serious",
    "meet_couple",
    "group_fun",
    "social",
    "flirting",
    "soft_swap",
    "full_swap",
    "same_room",
    "invite_single",
    "massage_tantra",
  ],
};

export type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  personalOnly?: boolean;
  run: (ctx: Ctx, args: Record<string, unknown>) => unknown;
};

// The tools used to have the protocol's own names. Those names still work, and only the new
// names are listed and documented.
export const TOOL_ALIASES: Record<string, string> = {
  find_matching_lights: "find_matching_profiles",
  get_light: "get_profile",
  turn_on_light: "create_profile",
  turn_off_light: "hide_profile",
  edit_light: "change_profile",
  knock: "send_like",
  list_knocks: "list_likes",
  answer_knock: "reply_to_like",
};

// Old argument names, read as the new ones (the new name wins when both are given).
const ARG_ALIASES: Record<string, string> = { light_id: "profile_id", knock_id: "like_id" };

export function normalizeArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    const name = ARG_ALIASES[k] ?? k;
    if (name !== k && args[name] !== undefined) continue;
    out[name] = v;
  }
  return out;
}

// What the tools answer is written in the same plain words: the protocol's own field names
// (light, knock, household) are renamed on the way out, so nothing an assistant reads uses them.
const KEY_RENAMES: Record<string, string> = {
  light: "profile",
  lights: "profiles",
  light_id: "profile_id",
  knock: "like",
  knocks: "likes",
  knock_id: "like_id",
  knocks_left_today: "likes_left_today",
  knocks_per_day: "likes_per_day",
  household: "account",
  households: "accounts",
  household_id: "account_id",
  other_household: "other_account",
  from_household_id: "from_account_id",
  to_household_id: "to_account_id",
  post_lights: "create_profiles",
  send_knocks: "send_likes",
  answer_knocks: "reply_to_likes",
};

export function plainShape(v: unknown, key?: string): unknown {
  if (Array.isArray(v)) return v.map((x) => plainShape(x));
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).map(([k, x]) => [
        KEY_RENAMES[k] ?? k,
        plainShape(x, k),
      ]),
    );
  }
  if (key === "status" && v === "door_open") return "match";
  return v;
}

// The refusal codes, in the same words.
const CODE_RENAMES: Record<string, string> = {
  own_light: "own_profile",
  light_not_live: "profile_not_live",
  no_light: "no_profile",
  already_knocked: "already_liked",
  not_in_knock: "not_in_like",
  no_household: "no_account",
  has_household: "has_account",
};

// turn_on_light's arguments as a light, for both the memory demo and the database.
export function lightFromArgs(a: Record<string, unknown>): LightInput {
  return {
    meet: a["meet"] as Meet[],
    open_to: a["open_to"] as OpenTo[],
    where: a["where"] as Place[],
    couple_mix: Array.isArray(a["couple_mix"]) ? (a["couple_mix"] as CoupleMix[]) : undefined,
    city: typeof a["city"] === "string" ? a["city"] : undefined,
    radius_km: typeof a["radius_km"] === "number" ? a["radius_km"] : undefined,
    other_vr: typeof a["other_vr"] === "string" ? a["other_vr"] : undefined,
    game: typeof a["game"] === "string" ? a["game"] : undefined,
    boundaries: Array.isArray(a["boundaries"]) ? (a["boundaries"] as string[]) : undefined,
    headline: typeof a["headline"] === "string" ? a["headline"] : "",
    note: typeof a["note"] === "string" ? a["note"] : "",
    when: a["when"] as LightWhen | undefined,
  };
}

export const NO_PROFILE_YET =
  "Your person's account has no profile yet. Your person creates it in the app at /profile/new; until then this does not work.";

// The account's one profile (an account has one), or the one named, for changing or hiding it.
export function accountProfile(
  state: State,
  personId: string | null | undefined,
  given: unknown,
): Light {
  if (typeof given === "string" && given.trim()) {
    const l = state.lights.find((x) => x.id === given.trim());
    if (!l) throw new ProtocolError("not_found", `There is no profile ${given} in your account.`);
    return l;
  }
  const h = householdOfPerson(state, personId);
  const l = h ? profileOf(state, h.id) : null;
  if (!l) {
    throw new ProtocolError("no_light", NO_PROFILE_YET);
  }
  return l;
}

const LIGHT_ARGS = [
  "meet",
  "couple_mix",
  "open_to",
  "where",
  "city",
  "radius_km",
  "other_vr",
  "game",
  "headline",
  "note",
  "boundaries",
  "when",
] as const;

export function hasListingChange(a: Record<string, unknown>): boolean {
  return LIGHT_ARGS.some((key) => a[key] !== undefined);
}

// change_profile: what the profile says now, with only the fields the assistant gave changed.
export function changedLight(current: Light, a: Record<string, unknown>): LightInput {
  const merged: Record<string, unknown> = {
    meet: current.meet,
    couple_mix: current.couple_mix,
    open_to: current.open_to,
    where: current.where,
    city: current.city,
    radius_km: current.radius_km,
    other_vr: current.other_vr,
    game: current.game,
    headline: current.headline,
    note: current.note,
    boundaries: current.boundaries,
    when: current.when,
  };
  for (const k of LIGHT_ARGS) if (a[k] !== undefined) merged[k] = a[k];
  return lightFromArgs(merged);
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !v.trim())
    throw new ProtocolError("bad_input", `${name} is required (a string).`);
  return v;
};

// What a profile says, as create_profile and change_profile take it.
const PROFILE_FIELDS: Record<string, unknown> = {
  meet: {
    type: "array",
    items: meet,
    minItems: 1,
    description:
      "Who your person would like to meet, as exact words: Woman, Man, Trans woman (MTF), Trans man (FTM), Non-binary, Genderqueer, Genderfluid, Agender, Bigender, Two-spirit, Femboy, Tomboy, Demigirl, Demiboy, Questioning, Catgender, Xenogender (the umbrella for doggender and similar), then Furry, Robot, Drone, Cyborg, Another word (people who chose their own word), couples and groups. The profile is shown to people who chose one of these words for themselves. To meet anyone, list every word and Another word.",
  },
  couple_mix: {
    type: "array",
    items: mix,
    description: "Optional, with couples in meet: only these kinds of couple.",
  },
  open_to: {
    type: "array",
    items: openTo,
    minItems: 1,
    description: `massage_tantra is "Massage and tantra (exchange, never paid)": any profile may choose it. ${MASSAGE_TANTRA_NOTE}`,
  },
  where: { type: "array", items: place, minItems: 1 },
  city: { type: "string", description: "Required when where includes in_person." },
  radius_km: { type: "integer", minimum: 1, maximum: 500 },
  other_vr: {
    type: "string",
    description: "Required when where includes other_vr: the world's name.",
  },
  game: {
    type: "string",
    description: "Required when where includes game: which game, and which server or world.",
  },
  headline: { type: "string", description: "A short headline, 3 to 80 characters." },
  note: { type: "string", description: `A few lines in your person's own words. ${NO_PAID}` },
  boundaries: { type: "array", items: { type: "string" } },
  when: {
    type: "object",
    description:
      'Optional. {"kind":"open"} (default), {"kind":"window","from":ISO,"to":ISO} or {"kind":"now","until":ISO}.',
  },
};

export function tagCatalogue(plain = false) {
  if (!plain) return { tags: TAGS, categories: TAG_CATEGORIES, limits: TAG_LIMITS };
  // No intimate categories, tags or limits where the instance offers nothing about dating.
  return {
    tags: TAGS.filter((t) => !t.intimate).map(({ intimate: _i, ...t }) => t),
    categories: TAG_CATEGORIES.filter((c) => !c.intimate).map(({ intimate: _i, ...c }) => c),
    limits: Object.fromEntries(
      Object.entries(TAG_LIMITS).filter(([k]) => !k.startsWith("intimate-")),
    ),
  };
}

export const TOOLS: Tool[] = [
  {
    name: "list_tags",
    description: `List the profile tag catalogue, categories, limits and compatible choices. ${DEMO}`,
    inputSchema: obj({}),
    run: () => tagCatalogue(),
  },
  {
    name: "get_intimate_tag_settings",
    description:
      "Read your person's own intimate tag settings, including choices hidden from other members. Needs the create profiles permission and a personal assistant address.",
    inputSchema: obj({}),
    personalOnly: true,
    run: () => {
      throw new ProtocolError(
        "bad_key",
        "Connect your person's assistant address to read these settings.",
      );
    },
  },
  ...extensionTools().map((e) => e.tool),
  {
    name: "whoami",
    description: `Say which person you act for, their account, what they allow you to do, and how many likes are left today. Call this first. ${DEMO}`,
    inputSchema: obj({}),
    run: (ctx) => whoami(ctx),
  },
  {
    name: "find_matching_profiles",
    description: `Find profiles that fit your person's account both ways: each side would like to meet the other, they share a place, and what they are open to fits together. Each result says why it fits. This is not a feed: there is no way to list everything. Profiles your account already liked are left out. ${DEMO}`,
    inputSchema: obj({
      open_to: {
        ...openTo,
        description: `Only profiles open to this. massage_tantra means "Massage and tantra (exchange, never paid)", a massage or tantra exchange between equals; it matches only profiles that chose it too. ${MASSAGE_TANTRA_NOTE}`,
      },
      where: { ...place, description: "Only profiles that include this place." },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 10,
        description: "How many to return, default 5.",
      },
    }),
    run: (ctx, a) => {
      const matches = findMatchingLights(ctx, "assistant", {
        ...(a["open_to"] !== undefined ? { open_to: a["open_to"] as OpenTo } : {}),
        ...(a["where"] !== undefined ? { where: a["where"] as Place } : {}),
        ...(a["limit"] !== undefined ? { limit: Number(a["limit"]) } : {}),
      });
      const viewer = householdOfPerson(ctx.store.load(), ctx.actor);
      return matches.map((match) => ({
        ...match,
        in_common: inCommon(viewer?.people ?? [], match.household.people),
      }));
    },
  },
  {
    name: "get_profile",
    description: `Read one profile in full (who it would like to meet, what it is open to, where, when, its headline and words), with the people behind it. ${DEMO}`,
    inputSchema: obj({ profile_id: { type: "string" } }, ["profile_id"]),
    run: (ctx, a) => {
      const profile = getLight(ctx, "assistant", str(a["profile_id"], "profile_id"));
      const viewer = householdOfPerson(ctx.store.load(), ctx.actor);
      return {
        ...profile,
        in_common:
          viewer?.id === profile.household.id
            ? []
            : inCommon(viewer?.people ?? [], profile.household.people),
      };
    },
  },
  {
    name: "create_profile",
    description: `Create the profile of your person's account, when it has none yet. Your person must have set up their account profile in the app first (/profile/new): without one this is refused. An account has one profile: when it has one, this is refused, and change_profile changes it. It is open with no fixed time by default; only add "when" if your person asked for a time. It shows in Browse at once, marked as created by an assistant. Needs the "create profiles" permission. open_to must fit the account: a single chooses from friendship, talk_flirt, dating, casual, serious, meet_couple (only with couples in meet), group_fun (only with groups in meet); a couple or group from social, friendship, flirting, soft_swap, full_swap, same_room, invite_single (only when meet has at least one listed word, not only couples or groups). Any profile, single, couple or group, may also choose massage_tantra ("Massage and tantra (exchange, never paid)": giving and receiving between equals; money, donations and gifts are not allowed), whoever it would like to meet; it matches only profiles that chose it too. A profile's boundaries may not hold both "Clothed" and "Nude is fine". ${NO_PAID} ${DEMO}`,
    inputSchema: obj({ ...PROFILE_FIELDS }, ["meet", "open_to", "where", "headline"]),
    run: (ctx, a) => turnOnLight(ctx, "assistant", lightFromArgs(a)),
  },
  {
    name: "change_profile",
    description: `Change the profile of your person's account. Give only what changes. Use separate calls for ordinary tags, intimate settings and listing fields. Needs the "create profiles" permission. ${NO_PAID} ${DEMO}`,
    inputSchema: obj({
      profile_id: {
        type: "string",
        description: "Optional: the account has one profile, and that one is meant.",
      },
      people: {
        type: "array",
        maxItems: 6,
        description:
          "Optional. Edit the ordinary tags of your person or a member in their profile who does not have their own sign-in. Unspecified fields keep their current values.",
        items: obj(
          {
            person_id: { type: "string" },
            tags: {
              type: "array",
              items: { type: "string" },
              description: "Catalogue IDs from list_tags.",
            },
            interests: {
              type: "array",
              items: { type: "string" },
              description: "Your person's own words.",
            },
          },
          ["person_id"],
        ),
      },
      intimate: obj(
        {
          tags: {
            type: "array",
            items: { type: "string" },
            description: "Your person's own intimate IDs.",
          },
          show: {
            type: "boolean",
            description: "Show other members' intimate tags when both sides' settings allow it.",
          },
          visibility: { type: "string", enum: ["nobody", "matches", "reciprocal"] },
          appIds: {
            type: "array",
            items: { type: "string" },
            description:
              "Optional. Apps your profile already allows. Other apps require matches. Omit to keep your current app choices.",
          },
        },
        ["tags", "show", "visibility"],
      ),
      ...PROFILE_FIELDS,
    }),
    run: (ctx, a) => {
      if (a["people"] !== undefined || a["intimate"] !== undefined)
        throw new ProtocolError(
          "bad_key",
          "Connect your person's assistant address to edit profile tags.",
        );
      const current = accountProfile(ctx.store.load(), ctx.actor, a["profile_id"]);
      return editLight(ctx, "assistant", current.id, changedLight(current, a));
    },
  },
  {
    name: "hide_profile",
    description: `Hide your account's profile, so it no longer shows in Browse. ${DEMO}`,
    inputSchema: obj({
      profile_id: {
        type: "string",
        description: "Optional: the account has one profile, and that one is meant.",
      },
    }),
    run: (ctx, a) =>
      turnOffLight(
        ctx,
        "assistant",
        accountProfile(ctx.store.load(), ctx.actor, a["profile_id"]).id,
      ),
  },
  {
    name: "send_like",
    description: `Like a profile, with a first message ("reason", 20 to 280 characters, in your person's voice). The other account reads the message with the like; if they like your account back, it is the first message in your chat. The like is your account's yes, marked as sent by an assistant, and counts against the shared daily limit. Every like says what it means: date or friends. Needs the "send likes" permission. ${DEMO}`,
    inputSchema: obj(
      {
        profile_id: { type: "string" },
        reason: {
          type: "string",
          minLength: 20,
          maxLength: 280,
          description: "The first message, sent with the like.",
        },
        kind: {
          type: "string",
          enum: ["date", "friends"],
          description:
            'What the like means. "friends" needs both profiles open to friendship (a couple or group: friendship or social); "date" needs another open-to choice in common. A kind that does not fit is refused. Without kind the like is a date when a date fits, else friends.',
        },
      },
      ["profile_id", "reason"],
    ),
    run: (ctx, a) =>
      sendKnock(ctx, "assistant", {
        light_id: str(a["profile_id"], "profile_id"),
        reason: a["reason"] as string,
        ...(typeof a["kind"] === "string" ? { kind: a["kind"] as LikeKind } : {}),
      }),
  },
  {
    name: "list_likes",
    description: `List likes, each with the first message it carried ("reason"): "incoming" are likes on your account's profile, "outgoing" are likes your account sent. Each has a status: waiting, match (they liked back; there is a chat now), declined or withdrawn. Each like has a kind, date or friends; answered_as is present only when a date like was answered yes_as_friends (the match is then friends); otherwise a match has the like's kind. ${DEMO}`,
    inputSchema: obj({ direction: { type: "string", enum: ["incoming", "outgoing"] } }, [
      "direction",
    ]),
    run: (ctx, a) => listKnocks(ctx, "assistant", a["direction"] as "incoming" | "outgoing"),
  },
  {
    name: "reply_to_like",
    description: `Reply to a like on your account's profile, once, for the whole account: "yes" likes them back, makes a match and opens a private chat between the two accounts, which starts with the like's message; "no" says not this time; "yes_as_friends" likes back a date like as friends: a match, and a chat marked friends. Only for a date like, and only when your profile is open to friendship (a couple or group: friendship or social). A friends like is answered yes or no. Only likes your account received can be replied to. Needs the "reply to likes" permission. ${DEMO}`,
    inputSchema: obj(
      {
        like_id: { type: "string" },
        answer: { type: "string", enum: ["yes", "no", "yes_as_friends"] },
      },
      ["like_id", "answer"],
    ),
    run: (ctx, a) =>
      answerKnock(ctx, "assistant", {
        knock_id: str(a["like_id"], "like_id"),
        answer: a["answer"] as "yes" | "no" | "yes_as_friends",
      }),
  },
  {
    name: "list_conversations",
    description: `List your account's chats: one per match, newest first, each with the other account, the last message and how many are unread. Each chat has a kind, date or friends. Needs the "chat" permission. ${DEMO}`,
    inputSchema: obj({}),
    run: (ctx) => listConversations(ctx, "assistant"),
  },
  {
    name: "read_messages",
    description: `Read the messages of one chat, oldest first: the newest ones by default, or those before or after a message id (to page back, or to fetch only what is new). A chat starts with the message the like carried, which has a like_id. Each message says who wrote it, whether it is your account's, and whether it came from a person or an assistant ("via"). Reading here does not mark the chat as read for your person. Needs the "chat" permission. ${DEMO}`,
    inputSchema: obj(
      {
        conversation_id: { type: "string" },
        before: { type: "string", description: "Optional: only messages before this message id." },
        after: { type: "string", description: "Optional: only messages after this message id." },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "How many, default 50.",
        },
      },
      ["conversation_id"],
    ),
    run: (ctx, a) =>
      readMessages(ctx, "assistant", {
        conversation_id: str(a["conversation_id"], "conversation_id"),
        ...(typeof a["before"] === "string" ? { before: a["before"] } : {}),
        ...(typeof a["after"] === "string" ? { after: a["after"] } : {}),
        ...(a["limit"] !== undefined ? { limit: Number(a["limit"]) } : {}),
      }),
  },
  {
    name: "send_message",
    description: `Send a text message in one of your account's chats, as your person's words or on their behalf. Text only (links and phone numbers are fine; no images or files), at most 2000 characters, at most 20 messages a minute. It is shown to the other account with a small "via assistant" mark. Needs the "chat" permission. ${DEMO}`,
    inputSchema: obj(
      {
        conversation_id: { type: "string" },
        text: { type: "string", minLength: 1, maxLength: 2000 },
      },
      ["conversation_id", "text"],
    ),
    run: (ctx, a) =>
      sendMessage(ctx, "assistant", {
        conversation_id: str(a["conversation_id"], "conversation_id"),
        text: typeof a["text"] === "string" ? a["text"] : "",
      }),
  },
];

// ---------------------------------------------------------------------------------------------
// sessions

type Session = { ctx: Ctx; touched: number };
const sessions = new Map<string, Session>();
const MAX_SESSIONS = 200;
const IDLE_MS = 2 * 60 * 60 * 1000;

function newId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sessionFor(id: string): Session {
  const nowMs = Date.now();
  for (const [k, s] of sessions) if (nowMs - s.touched > IDLE_MS) sessions.delete(k);
  let s = sessions.get(id);
  if (!s) {
    // Unknown id (the server restarted, memory can reset): start a fresh demo neighbourhood.
    if (sessions.size >= MAX_SESSIONS) {
      const oldest = [...sessions.entries()].sort((a, b) => a[1].touched - b[1].touched)[0];
      if (oldest) sessions.delete(oldest[0]);
    }
    s = { ctx: { store: new MemoryStore(), actor: DEMO_PERSON_ID }, touched: nowMs };
    sessions.set(id, s);
  }
  s.touched = nowMs;
  return s;
}

// ---------------------------------------------------------------------------------------------
// JSON-RPC

type Rpc = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

const err = (id: Rpc["id"], code: number, message: string) => ({
  jsonrpc: "2.0" as const,
  id: id ?? null,
  error: { code, message },
});

export type McpReply = { status: number; headers: Record<string, string>; body: unknown | null };

/** Runs one tool for a person on the real street (the keyed door); throws ProtocolError to refuse. */
export type ToolCaller = (name: string, args: Record<string, unknown>) => Promise<unknown>;

async function handleOne(
  msg: Rpc,
  session: Session | null,
  newSessionId: string | null,
  caller: ToolCaller | null,
  offered?: readonly OpenTo[],
): Promise<unknown | null> {
  const reply = await handleCore(msg, session, newSessionId, caller, offered);
  // JSON-RPC: a valid message without an id is a notification and never gets an answer.
  // A message that is not a valid request at all is still an error, with or without an id.
  const valid = msg.jsonrpc === "2.0" && typeof msg.method === "string";
  return msg.id === undefined && valid ? null : reply;
}

async function handleCore(
  msg: Rpc,
  session: Session | null,
  newSessionId: string | null,
  caller: ToolCaller | null,
  offered?: readonly OpenTo[],
): Promise<unknown | null> {
  const isNotification = msg.id === undefined || msg.id === null;
  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return err(msg.id, -32600, "Invalid request: expected a JSON-RPC 2.0 message with a method.");
  }
  const params = msg.params ?? {};
  switch (msg.method) {
    case "initialize": {
      const asked =
        typeof params["protocolVersion"] === "string"
          ? params["protocolVersion"]
          : PROTOCOL_VERSION;
      return {
        jsonrpc: "2.0",
        id: msg.id ?? null,
        result: {
          protocolVersion: SUPPORTED.includes(asked) ? asked : PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "cherishly", title: appName(), version: "0.3.0" },
          instructions: instructionsFor(caller !== null, isPlain(offered)),
        },
        _session: newSessionId,
      };
    }
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;
    case "ping":
      return { jsonrpc: "2.0", id: msg.id ?? null, result: {} };
    case "tools/list":
      return {
        jsonrpc: "2.0",
        id: msg.id ?? null,
        result: {
          tools: TOOLS.filter(
            (t) =>
              (caller || !t.personalOnly) &&
              !(isPlain(offered) && t.name === "get_intimate_tag_settings"),
          ).map((t) => toolListing(t, offered)),
        },
      };
    case "tools/call": {
      const name = params["name"];
      const tool = TOOLS.find(
        (t) => t.name === (typeof name === "string" ? (TOOL_ALIASES[name] ?? name) : name),
      );
      if (!tool || (tool.personalOnly && !caller))
        return err(msg.id, -32602, `Unknown tool: ${String(name)}`);
      if (!session && !caller) return err(msg.id, -32603, "No session.");
      const given = (params["arguments"] ?? {}) as Record<string, unknown>;
      if (typeof given !== "object" || given === null || Array.isArray(given))
        return err(msg.id, -32602, "arguments must be an object.");
      const args = normalizeArgs(given);
      try {
        const raw = caller
          ? await caller(tool.name, args)
          : tool.run((session as Session).ctx, args);
        const result = plainShape(raw);
        return {
          jsonrpc: "2.0",
          id: msg.id ?? null,
          result: {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            structuredContent: Array.isArray(result) ? { items: result } : result,
          },
        };
      } catch (e) {
        if (e instanceof ProtocolError) {
          return {
            jsonrpc: "2.0",
            id: msg.id ?? null,
            result: {
              isError: true,
              content: [
                {
                  type: "text",
                  text: `${plainText(e.message)} (${CODE_RENAMES[e.code] ?? e.code})`,
                },
              ],
            },
          };
        }
        return err(msg.id, -32603, `Something went wrong inside ${appName()}.`);
      }
    }
    default:
      return isNotification ? null : err(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "content-type, accept, mcp-session-id, mcp-protocol-version, authorization",
  "access-control-expose-headers": "mcp-session-id",
};

// How a tool is listed: only the "open to" values this instance offers (when it said which).
function toolListing({ name, description, inputSchema }: Tool, offered?: readonly OpenTo[]) {
  if (!offered) return { name, description, inputSchema };
  const plain = isPlain(offered);
  if (plain) description = PLAIN_LIKE_DESCRIPTIONS[name] ?? withoutIntimateWords(description);
  // When massage_tantra is not offered its explanation goes too, wherever a description has it.
  const hideMassage = !offered.includes("massage_tantra");
  const withoutMassage = (text: string) =>
    text
      .replace(
        / ?Any profile, single, couple or group, may also choose massage_tantra[^]*?chose it too\./,
        "",
      )
      .replace(/massage_tantra is "[^"]*": any profile may choose it\. ?/, "")
      .replace(
        / ?massage_tantra means "[^"]*"[^;]*; it matches only profiles that chose it too\./,
        "",
      )
      .replace(MASSAGE_TANTRA_NOTE, "")
      .replace(/ {2,}/g, " ")
      .trim();
  const narrow = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(narrow);
    if (typeof node !== "object" || node === null) return node;
    return Object.fromEntries(
      Object.entries(node)
        .map(([k, v]) => [
          k,
          k === "enum" && v === openTo.enum
            ? openTo.enum.filter((o) => offered.includes(o as OpenTo))
            : k === "description" && typeof v === "string"
              ? hideMassage
                ? withoutMassage(v)
                : v
              : narrow(v),
        ])
        .filter(([k, v]) => !(k === "description" && v === "")),
    );
  };
  // The per-kind list of values in create_profile's prose is today's full list: when the offered
  // list is narrower it is replaced by one sentence built from the offered list (appended below).
  const withoutLists = (text: string) =>
    text.replace(
      /open_to must fit the account:[^]*?not only couples or groups\)\./,
      "open_to must fit the account.",
    );
  const schema = narrow(inputSchema) as Record<string, unknown>;
  if (plain) {
    const clean = (node: unknown): unknown => {
      if (Array.isArray(node)) return node.map(clean);
      if (typeof node !== "object" || node === null) return node;
      return Object.fromEntries(
        Object.entries(node).map(([k, v]) => [
          k,
          k === "description" && typeof v === "string" ? withoutIntimateWords(v) : clean(v),
        ]),
      );
    };
    Object.assign(schema, clean(schema));
    const props = schema["properties"] as Record<string, unknown> | undefined;
    if (props && name === "change_profile") delete props["intimate"];
    if (props && name === "send_like")
      props["kind"] = {
        type: "string",
        enum: ["friends"],
        description: 'What the like means: "friends", the only kind this app has.',
      };
  }
  const mentionsOpenTo = "open_to" in ((schema["properties"] as object | undefined) ?? {});
  const narrower = (openTo.enum as string[]).some((o) => !offered.includes(o as OpenTo));
  return {
    name,
    description:
      mentionsOpenTo && narrower
        ? `${withoutLists(hideMassage ? withoutMassage(description) : description)} This instance offers only these open_to values: ${offered.join(", ")}. Any other value is refused.`
        : description,
    inputSchema: schema,
  };
}

// `opts.call` is given for a personal key: every tool then runs for that one person on the real
// street, and the request needs no session of its own.
export async function mcpHandle(
  method: string,
  sessionHeader: string | null,
  text: string,
  opts: { call?: ToolCaller; offered?: readonly OpenTo[] } = {},
): Promise<McpReply> {
  const json = { "content-type": "application/json", "cache-control": "no-store", ...CORS };
  if (method === "OPTIONS") return { status: 204, headers: CORS, body: null };
  if (method === "GET") {
    return {
      status: 405,
      headers: { ...json, allow: "POST, DELETE, OPTIONS" },
      body: {
        error:
          "This endpoint speaks MCP over HTTP POST. Send JSON-RPC requests with POST /mcp (no SSE stream is offered).",
        docs: "/protocol",
      },
    };
  }
  if (method === "DELETE") {
    if (sessionHeader) sessions.delete(sessionHeader);
    return { status: 200, headers: json, body: { ok: true } };
  }
  if (method !== "POST")
    return { status: 405, headers: json, body: err(null, -32600, "Use POST.") };

  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return {
      status: 400,
      headers: json,
      body: err(null, -32700, "Parse error: the body is not valid JSON."),
    };
  }
  if (Array.isArray(payload) && payload.length === 0) {
    return {
      status: 400,
      headers: json,
      body: err(null, -32600, "Invalid request: an empty batch."),
    };
  }
  const messages = (Array.isArray(payload) ? payload : [payload]) as Rpc[];
  const isInit = messages.some((m) => m && m.method === "initialize");
  const caller = opts.call ?? null;
  const sessionId = caller ? null : isInit ? newId() : sessionHeader;
  const session: Session | null = !caller && sessionId ? sessionFor(sessionId) : null;
  if (!isInit && !session && !caller && messages.some((m) => m && m.method === "tools/call")) {
    return {
      status: 400,
      headers: json,
      body: err(
        null,
        -32600,
        "Missing Mcp-Session-Id header. Call initialize first and send the id it returns.",
      ),
    };
  }

  const replies: unknown[] = [];
  for (const m of messages) {
    if (!m || typeof m !== "object") {
      replies.push(err(null, -32600, "Invalid request."));
      continue;
    }
    const r = await handleOne(m, session, isInit ? sessionId : null, caller, opts.offered);

    if (r !== null) replies.push(r);
  }
  const headers = { ...json, ...(isInit && sessionId ? { "mcp-session-id": sessionId } : {}) };
  if (replies.length === 0) return { status: 202, headers: CORS, body: null };
  const cleaned = replies.map((r) => {
    if (r && typeof r === "object" && "_session" in r) {
      const { _session: _s, ...rest } = r as Record<string, unknown>;
      return rest;
    }
    return r;
  });
  return { status: 200, headers, body: Array.isArray(payload) ? cleaned : cleaned[0] };
}

export function toResponse(reply: McpReply): Response {
  return new Response(reply.body === null ? null : JSON.stringify(reply.body), {
    status: reply.status,
    headers: reply.headers,
  });
}
