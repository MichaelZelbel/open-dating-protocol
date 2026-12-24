import type { Door, Like, Listing, Mandate } from "./types";

export const DEFAULT_LIKES_PER_DAY = 10;
export const REASON_MIN = 20;
export const REASON_MAX = 280;
export const MESSAGE_MAX = 2000;
export const MESSAGES_PER_MINUTE = 20;
export const MESSAGES_PER_DAY = 500;
export const DAY_MS = 24 * 60 * 60 * 1000;

/** What every door says to a like or message meant for a made-up profile. The database says the same (0067). */
/** A chat that can only be read has an id of its own kind (db/migrations/0107_earlier_chats.sql). */
export const isEarlierChat = (id: string) => id.startsWith("old_");

export const FICTIONAL_SAMPLE_REFUSAL =
  "This is a fictional sample profile. No person receives likes or messages here.";
/** What every door says to a like for a profile that said no to one before. The database says the same (0073). */
export const DECLINED_BEFORE_REFUSAL =
  "They said not this time. You cannot like this profile again.";
/**
 * What every door says once a member's likes for the day are used up: the like form, the app's own
 * request and the assistant. The database says the same (send_like, 0079).
 */
export function dailyLimitRefusal(perDay: number): string {
  return `The daily limit of ${perDay} likes is used up. The limit counts likes through the app and through the assistant together.`;
}
/** The notice on every made-up profile, on cards and pages. */
export const MADE_UP_NOTICE = "Made up, nobody is active here";

export class ProtocolError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ProtocolError";
    this.code = code;
  }
}

export const DOOR_LABEL: Record<Door, string> = {
  person: "Sent by you",
  assistant: "Sent by their assistant",
};

// Old records may carry the retired "ai_helped" door: they read as a person.
export function normalDoor(d: unknown): Door {
  return d === "assistant" ? "assistant" : "person";
}

/** Who did it, on the account's own activity list: a person, their assistant, or the person in Telegram. */
export function activityDoorLabel(d: unknown): string {
  if (d === "assistant") return "Assistant";
  if (d === "telegram") return "Telegram";
  return "Person";
}

// The label as seen by the one who reads it: your own actions say "you", others say "them".
export function doorLabel(door: Door, mine: boolean, kind: "listing" | "like" = "like"): string {
  const verb = kind === "listing" ? "Posted" : "Sent";
  if (normalDoor(door) === "person") return mine ? `${verb} by you` : `${verb} by them`;
  return mine ? `${verb} by your assistant` : `${verb} by their assistant`;
}

export function isExpired(listing: Pick<Listing, "when">, now: Date): boolean {
  const w = listing.when;
  if (w.kind === "now") return new Date(w.until).getTime() < now.getTime();
  if (w.kind === "window") return new Date(w.to).getTime() < now.getTime();
  return false;
}

// A listing is on the browse when it is on and not past its time. A listing never goes stale: it stays on until its owner turns it off. Whoever runs the
// household's account speaks for it, so a listing is on as soon as it is written.
export function isLive(listing: Listing, now: Date): boolean {
  return listing.status === "on" && !listing.retired && !isExpired(listing, now);
}

export function validateReason(reason: unknown): string {
  const r = typeof reason === "string" ? reason.trim() : "";
  if (r.length === 0) {
    throw new ProtocolError(
      "reason_required",
      "A like needs a reason: say in your own words why you are liking.",
    );
  }
  if (r.length < REASON_MIN) {
    throw new ProtocolError(
      "reason_too_short",
      `Give a bit more: the reason needs at least ${REASON_MIN} characters (it has ${r.length}).`,
    );
  }
  if (r.length > REASON_MAX) {
    throw new ProtocolError(
      "reason_too_long",
      `Keep it shorter: the reason can have at most ${REASON_MAX} characters (it has ${r.length}).`,
    );
  }
  return r;
}

export function likesSentInLastDay(likes: Like[], householdId: string, now: Date): number {
  return likes.filter(
    (k) =>
      k.from_household_id === householdId &&
      now.getTime() - new Date(k.created_at).getTime() < DAY_MS,
  ).length;
}

export function likesLeft(
  likes: Like[],
  mandate: Pick<Mandate, "likes_per_day">,
  householdId: string,
  now: Date,
): number {
  return Math.max(0, mandate.likes_per_day - likesSentInLastDay(likes, householdId, now));
}

// Text only: control characters other than line breaks and tabs are dropped (as in the database).
export function cleanMessage(text: unknown): string {
  // eslint-disable-next-line no-control-regex
  const t = (typeof text === "string" ? text : "").replace(/[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
  const body = t.trim();
  if (!body) throw new ProtocolError("empty", "Write something first.");
  if (body.length > MESSAGE_MAX) {
    throw new ProtocolError(
      "too_long",
      `Keep a message under ${MESSAGE_MAX} characters (it has ${body.length}).`,
    );
  }
  return body;
}
