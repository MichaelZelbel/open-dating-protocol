// The protocol's own types. Pure TypeScript, no React. Field names are snake_case so the same
// shapes travel over MCP without a mapping layer. v2: see SPEC.md §9.

// Where people meet. `other_vr` and `game` carry a name the person typed (Listing.other_vr, Listing.game).
export type Place =
  "in_person" | "vrchat" | "resonite" | "chilloutvr" | "second_life" | "other_vr" | "game" | "call";

// Who a profile would like to meet: any of the listed words (matching.ts I_AM_WORDS: the Gender and Also groups), "Another
// word" (people who chose their own word), "couples" or "groups". Exact words, no hidden groups.
export type Meet = string;
export type CoupleMix = "woman_man" | "two_women" | "two_men";

export type SingleOpenTo =
  | "friendship"
  | "talk_flirt"
  | "dating"
  | "casual"
  | "serious"
  | "meet_couple"
  | "group_fun"
  | "massage_tantra";
export type HouseholdOpenTo =
  | "social"
  | "friendship"
  | "flirting"
  | "soft_swap"
  | "full_swap"
  | "same_room"
  | "invite_single"
  | "massage_tantra";
export type OpenTo = SingleOpenTo | HouseholdOpenTo;

// Two doors: the app (a person) and the assistant (MCP). Old records may say "ai_helped": read as person.
export type Door = "person" | "assistant";

export type Person = {
  id: string;
  name: string;
  age: number;
  /** the words the person chose for themselves ("I am"), exactly as chosen */
  genders: string[];
  pronouns?: string;
  orientation?: string;
  boundaries: string[];
  /** Public catalogue IDs projected from the portable terms. */
  tags?: string[];
  /** Viewer-authorized intimate IDs returned by Cherishly only. */
  intimate_tags?: string[];
  interests: string[];
  /** false while invited and not joined yet */
  joined: boolean;
  verified?: boolean;
};

export type HouseholdKind = "single" | "couple" | "group";

export type PictureKind = "photo" | "avatar" | "game_character";

/**
 * One picture or short video of a fictional sample profile, as an address Cherishly's server
 * answers by reading that sample's own Space record again. Not a copy, and only ever a sample's:
 * a real person's Space media is read by their own browser with their own account.
 */
export type SampleImage = { url: string; alt: string; kind: PictureKind };
export type SampleVideo = { url: string; poster: string; alt: string; duration_ms: number };
export type SampleGallery = { images: SampleImage[]; videos: SampleVideo[] };

export type Household = {
  id: string;
  /** AT account that owns this profile; app-only identity link, not a profile field. */
  odp_did?: string;
  /** Owner-held Space. Other profiles are read through the current viewer's server projection. */
  odp_owner_space?: string;
  kind: HouseholdKind;
  display_name: string;
  people: Person[];
  home_base?: string;
  about: string;
  /** "" for real profiles: the app draws a lamp-lit window with initials */
  picture: string;
  picture_kind: PictureKind | "none";
  verified: boolean;
  last_active: string;
  /** fictional example profile, with scripted replies */
  example?: boolean;
  /**
   * One of the ten operator-held did:web sample profiles on the server's allowlist, read from its
   * own Space record like a member's. It receives no likes and no messages, by the server's rule.
   */
  sample?: boolean;
  /** A shared record from an independent profile home. Cherishly can display it. */
  odp_imported?: boolean;
  /** A sample's pictures and videos, read through from its own Space. Samples only. */
  sample_media?: SampleGallery;
};

export type ListingWhen =
  { kind: "open" } | { kind: "window"; from: string; to: string } | { kind: "now"; until: string };

export type Listing = {
  id: string;
  household_id: string;
  meet: Meet[];
  /** only when meet includes couples; empty or missing means any couple */
  couple_mix?: CoupleMix[];
  open_to: OpenTo[];
  where: Place[];
  city?: string;
  radius_km?: number;
  other_vr?: string;
  game?: string;
  headline: string;
  note: string;
  boundaries: string[];
  when: ListingWhen;
  status: "on" | "off";
  /**
   * An account has one profile (2026-11-16). An older extra profile was put away instead of
   * deleted, so the likes and chats that point at it stay: it is off and cannot come back.
   */
  retired?: boolean;
  written_by?: string;
  posted_via: Door;
  created_at: string;
  last_confirmed_at: string;
};

export type LikeStatus = "waiting" | "matched" | "declined" | "withdrawn";

/** What a like means: a date, or getting to know each other as friends */
export type LikeKind = "date" | "friends";

export type Like = {
  id: string;
  listing_id: string;
  from_household_id: string;
  to_household_id: string;
  reason: string;
  sent_via: Door;
  sent_by?: string;
  created_at: string;
  /** "waiting" until the profile it was sent to answers; a yes opens the door (and a chat) */
  status: LikeStatus;
  /** who answered for the receiving household, through which door, and when */
  answered_by?: string;
  answered_via?: Door;
  answered_at?: string;
  /** what the like means as sent; a like without one reads as "date" */
  kind?: LikeKind;
  /** set only when a date like was answered "yes, as friends"; the match is then friends */
  answered_as?: "friends";
};

export type Mandate = {
  person_id: string;
  may: {
    browse: boolean;
    post_listings: boolean;
    send_likes: boolean;
    answer_likes: boolean;
    /** read and write messages in the profile's chats */
    chat: boolean;
    /** answer a like with yes (off until the person turns it on) */
    say_yes: boolean;
  };
  likes_per_day: number;
  /** true where the limit comes from the member's plan and cannot be set */
  limit_fixed?: boolean;
};

// A chat between two profiles, opened when a like between them is accepted. One per pair.
export type Conversation = {
  id: string;
  household_a: string;
  household_b: string;
  like_id?: string;
  created_at: string;
  closed?: boolean;
  /** what the chat is, from its latest match; missing reads as "date" */
  kind?: LikeKind;
  /** household id -> when it last read this conversation */
  read?: Record<string, string>;
};

export type Message = {
  id: string;
  seq: number;
  conversation_id: string;
  household_id: string;
  person_id?: string;
  /** whether a person wrote it in the app, or their assistant */
  via: Door;
  text: string;
  at: string;
  /** the like this message came with: a chat starts with the message the like carried */
  like_id?: string;
};

// What a profile sees of a conversation (the database and the demo answer with the same shape).
export type ConversationView = {
  id: string;
  like_id?: string;
  created_at: string;
  closed: boolean;
  kind?: LikeKind;
  other: Pick<Household, "id" | "display_name" | "kind" | "picture" | "picture_kind" | "example">;
  last_message?: MessageView;
  unread: number;
  /** a chat from another app that opened here: since when both can write again */
  joined_at?: string;
  /** changes when older lines came in, which stand above what a page has shown */
  history?: number;
};

export type MessageView = {
  id: string;
  seq: number;
  conversation_id: string;
  household_id: string;
  mine: boolean;
  /** the person's name, or the profile's when no person is behind it */
  author: string;
  person_id?: string;
  via: Door;
  text: string;
  at: string;
  /** set on the message a like carried, which opens the chat */
  like_id?: string;
  /** the app a line was brought in from; none on what was written here */
  from?: string;
};

/** A line of a chat that can only be read. Only the reader's own side has names. */
export type EarlierLine = {
  id: string;
  mine: boolean;
  person_id?: string;
  person?: string;
  /** which of several people on the other side wrote it: 1, 2 and so on */
  speaker?: number;
  via: Door;
  text: string;
  at: string;
};

/**
 * A chat from the member's own account that can only be read. It never says who the other side is or
 * why nobody can write in it.
 */
export type EarlierChat = {
  id: string;
  read_only: true;
  app: string;
  created_at: string;
  note?: string;
};

export type ActivityEntry = {
  id: string;
  at: string;
  door: Door;
  household_id: string;
  person_id?: string;
  text: string;
};

// A scripted reply of an example profile: it answers `after_ms` after the like. Example
// realism only; real profiles answer for real.
export type ScriptedReply = { answer: "yes" | "no"; after_ms: number };

export type State = {
  version: 2;
  households: Household[];
  listings: Listing[];
  likes: Like[];
  mandates: Mandate[];
  activity: ActivityEntry[];
  /** like id -> the example profile's scripted reply */
  script: Record<string, ScriptedReply>;
  /** only in the in-memory demo; the app reads chats from the database apart from the browse */
  conversations?: Conversation[];
  messages?: Message[];
  /** what this instance offers (the database's app_choices); absent means every value */
  choices?: AppChoices;
};

/** The instance's purpose setting as the database reports it. */
export type AppChoices = {
  purpose: string;
  open_to: OpenTo[];
  /** "walking partner" under the walking purpose, else null */
  purpose_word: string | null;
};
