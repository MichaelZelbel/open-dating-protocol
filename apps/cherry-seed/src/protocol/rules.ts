import type { Door, Knock, Light, Mandate } from "./types";

export const DEFAULT_KNOCKS_PER_DAY = 10;
export const REASON_MIN = 20;
export const REASON_MAX = 280;
export const MESSAGE_MAX = 2000;
export const MESSAGES_PER_MINUTE = 20;
export const MESSAGES_PER_DAY = 500;
export const DAY_MS = 24 * 60 * 60 * 1000;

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

// The label as seen by the one who reads it: your own actions say "you", others say "them".
export function doorLabel(door: Door, mine: boolean, kind: "light" | "knock" = "knock"): string {
  const verb = kind === "light" ? "Posted" : "Sent";
  if (normalDoor(door) === "person") return mine ? `${verb} by you` : `${verb} by them`;
  return mine ? `${verb} by your assistant` : `${verb} by their assistant`;
}

export function isExpired(light: Pick<Light, "when">, now: Date): boolean {
  const w = light.when;
  if (w.kind === "now") return new Date(w.until).getTime() < now.getTime();
  if (w.kind === "window") return new Date(w.to).getTime() < now.getTime();
  return false;
}

// A light is on the street when it is on and not past its time. A light never goes stale: it stays on until its owner turns it off. Whoever runs the
// household's account speaks for it, so a light is on as soon as it is written.
export function isLive(light: Light, now: Date): boolean {
  return light.status === "on" && !light.retired && !isExpired(light, now);
}

export function validateReason(reason: unknown): string {
  const r = typeof reason === "string" ? reason.trim() : "";
  if (r.length === 0) {
    throw new ProtocolError(
      "reason_required",
      "A knock needs a reason: say in your own words why you are knocking.",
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

export function knocksSentInLastDay(knocks: Knock[], householdId: string, now: Date): number {
  return knocks.filter(
    (k) =>
      k.from_household_id === householdId &&
      now.getTime() - new Date(k.created_at).getTime() < DAY_MS,
  ).length;
}

export function knocksLeft(
  knocks: Knock[],
  mandate: Pick<Mandate, "knocks_per_day">,
  householdId: string,
  now: Date,
): number {
  return Math.max(0, mandate.knocks_per_day - knocksSentInLastDay(knocks, householdId, now));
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
