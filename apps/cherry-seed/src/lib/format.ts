import {
  ANOTHER_WORD,
  COUPLE_MIX_LABEL,
  MEET_PEOPLE,
  meetLabel,
  OPEN_TO_LABEL,
  openToLabel,
  PLACE_LABEL,
  genderText,
  joinList,
  placeName,
} from "@/protocol/matching";
import type { Household, Light, LightWhen, OpenTo, Person, Place } from "@/protocol/types";

export { meetLabel, OPEN_TO_LABEL, PLACE_LABEL };

export const KIND_LABEL: Record<Household["kind"], string> = {
  single: "Single",
  couple: "Couple",
  group: "Group",
};

export const PICTURE_KIND_LABEL: Record<Household["picture_kind"], string> = {
  photo: "Photo",
  avatar: "Avatar",
  game_character: "Game character",
  none: "No picture",
};

export const ALL_PLACES: Place[] = [
  "in_person",
  "vrchat",
  "resonite",
  "chilloutvr",
  "second_life",
  "other_vr",
  "game",
  "call",
];

// "VRChat and in person": the name of a place is only capitalised at the start of a phrase.
export const placeText = (p: Place[], light?: Pick<Light, "other_vr" | "game">) =>
  joinList(
    p.map((x, i) => {
      const name = light ? placeName(light, x) : PLACE_LABEL[x];
      return i > 0 && (x === "in_person" || x === "call" || (x === "game" && !light?.game))
        ? name.toLowerCase()
        : name;
    }),
  );

export function meetText(l: Pick<Light, "meet" | "couple_mix">): string {
  const people = l.meet.filter((m) => m !== "couples" && m !== "groups");
  const everyone = MEET_PEOPLE.every((m) => l.meet.includes(m));
  const parts: string[] = everyone
    ? ["anyone"]
    : people.map((m) =>
        m === ANOTHER_WORD ? "people using their own word" : m.toLowerCase(),
      );
  for (const m of l.meet) {
    if (m === "couples")
      parts.push(
        l.couple_mix?.length
          ? `couples (${joinList(l.couple_mix.map((c) => COUPLE_MIX_LABEL[c]))})`
          : "couples",
      );
    if (m === "groups") parts.push("groups");
  }
  return joinList(parts);
}

// Commas only: the labels themselves hold an "and" ("Talk and flirt").
export const openToText = (o: OpenTo[]) =>
  o.map((x, i) => (i === 0 ? openToLabel(x) : openToLabel(x).toLowerCase())).join(", ");

export function whereLine(
  l: Pick<Light, "where" | "city" | "radius_km" | "other_vr" | "game">,
): string {
  const places = placeText(l.where, l);
  if (!l.city) return places;
  return l.radius_km
    ? `${places}, within ${l.radius_km}${NBSP}km of ${l.city}`
    : `${places}, in ${l.city}`;
}

const A_KIND: Record<Household["kind"], string> = {
  single: "One person",
  couple: "A couple",
  group: "A group",
};
const SHOWN_AS: Record<Household["picture_kind"], string> = {
  photo: "shown with a photo",
  avatar: "shown as an avatar",
  game_character: "shown as a game character",
  none: "no picture yet",
};

// One plain sentence instead of a string of dot-separated labels.
export function householdSummary(h: Household): string {
  const where = h.home_base ? ` in ${h.home_base}` : "";
  return `${A_KIND[h.kind]}${where}, ${SHOWN_AS[h.picture_kind]}${h.verified || h.example ? "" : ", not verified yet"}.`;
}

export function displayName(h: Household): string {
  return h.example ? h.display_name.replace(/^Example:\s*/i, "") : h.display_name;
}

export function profileCopy(h: Household, copy: string): string {
  return h.example
    ? copy.replace(/^Fictional (?:test (?:couple|person|group)|sparse profile)\.\s*/i, "")
    : copy;
}

export function personLine(p: Person): string {
  const word = genderText(p).toLowerCase();
  const age = p.age ? `, ${p.age}` : "";
  return `${p.name}${age}, ${p.pronouns ?? word}`;
}

// "Mara & Jonas, a couple" for two or more, "Juniper, 26, she/they" for one: no name printed twice.
export function cardHeading(h: Household): string {
  if (h.kind === "single") {
    const p = h.people[0];
    return p ? personLine(p) : displayName(h);
  }
  return `${displayName(h)}, ${h.kind === "couple" ? "a couple" : "a group"}`;
}

const dayFmt = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function whenText(w: LightWhen): string {
  if (w.kind === "open") return "Open, no fixed time";
  if (w.kind === "now") return "Available now";
  const from = new Date(w.from);
  const to = new Date(w.to);
  const sameDay = from.toDateString() === to.toDateString();
  const end = sameDay
    ? new Intl.DateTimeFormat("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(to)
    : dayFmt.format(to);
  return `${dayFmt.format(from)} to ${end}`;
}

export const NBSP = " ";

export function ago(iso: string, now: Date): string {
  const s = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 1000));
  if (s < 90) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}${NBSP}min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h}${NBSP}h ago`;
  const d = Math.round(h / 24);
  return `${d}${NBSP}days ago`;
}

export const PICTURE_NOTE: Record<Household["picture_kind"], string> = {
  photo: "",
  avatar: "An avatar counts as much as a face here.",
  game_character: "A game character counts as much as a face here.",
  none: "",
};

// "Your account: Mara and Jonas"
export function porchTitle(h: Household | null | undefined): string {
  return h ? `Your account: ${h.display_name}` : "Your account";
}
