// What the media endpoint shows of a member's pictures and videos. The database decides what others
// may see (public.gate_owner_pictures); this file asks it, and shapes the manifest and the single
// pictures and videos from its answer. Others get a picture only once the database says so, and a
// video only when the database says so of the video itself: a video's poster is the member's own
// picture, so a harmless poster never lets its video through. A gate that cannot answer, or leaves
// an item out of its answer, hides it from everyone but its owner; nothing is written, so
// publishing is never blocked.
import {
  MAX_IMAGES,
  MAX_VIDEOS,
  MediaRefusal,
  pickSampleBlob,
  sampleMediaRows,
  type MediaKind,
} from "./sample-media.ts";
import { memberAddress } from "./blob-hash.ts";

type Value = Record<string, unknown>;

/** Accept legacy lead-only profiles without renumbering any items in a newer gallery. */
export function withLegacyLead(profile: Value): Value {
  if (profile.images === undefined && profile.picture && typeof profile.picture === "object")
    return {
      ...profile,
      images: [{ image: profile.picture, kind: profile.pictureKind, alt: "Profile picture" }],
    };
  return profile;
}

export function pickOwnedBlob(profile: Value, kind: MediaKind, index: number) {
  return pickSampleBlob(withLegacyLead(profile), kind, index);
}

export type GateKind = "image" | "poster" | "video";
export type GateItem = { cid: string; kind: GateKind; position: number };
/** What the check is doing with an item, told to its owner only (0080): waiting, passed or not passed. */
export type MediaState = "checking" | "shown" | "kept_off";
export type Gate = { visible: boolean; notShown: string | null; state?: MediaState };
const STATES: readonly string[] = ["checking", "shown", "kept_off"];
/** Keyed by kind and cid (`gateKey`); `null` when the gate could not answer. */
export type Gates = Map<string, Gate> | null;

/** The same blob named as a picture and as a video is two questions, never one answer. */
export const gateKey = (kind: GateKind, cid: string) => `${kind}:${cid}`;

/**
 * The slots of these kinds whose blob a member's record declares readably, under an address that
 * names its bytes (blob-hash.ts). A blob under any other address is never served, so it is never
 * noted either: noted, it would wait in the check's queue for good (0084).
 */
function slots(profile: Value, kinds: GateKind[]): GateItem[] {
  const items: GateItem[] = [];
  for (const kind of kinds) {
    for (let position = 0; position < (kind === "image" ? MAX_IMAGES : MAX_VIDEOS); position++) {
      try {
        const cid = pickOwnedBlob(profile, kind, position).blob.cid;
        if (memberAddress(cid)) items.push({ cid, kind, position });
      } catch (error) {
        if (!(error instanceof MediaRefusal)) throw error;
      }
    }
  }
  return items;
}

/** Every picture and video poster the record names and declares readably: what the check reads. */
export const pictureItems = (profile: Value): GateItem[] => slots(profile, ["image", "poster"]);

/** The pictures and posters, and every video itself: what the gate is asked before anything is served. */
export const mediaItems = (profile: Value): GateItem[] =>
  slots(profile, ["image", "poster", "video"]);

type Rpc = {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

/** The gate's answer per item; `null` when it cannot answer, or answers anything but the items asked. */
export async function gatePictures(
  admin: Rpc,
  householdId: string,
  items: GateItem[],
  options: { owner?: boolean; complete?: boolean } = {},
): Promise<Gates> {
  const gates = new Map<string, Gate>();
  if (items.length === 0 && !options.complete) return gates;
  try {
    const { data, error } = await admin.rpc("gate_owner_pictures", {
      p_household_id: householdId,
      p_items: items,
      p_complete: options.complete ?? false,
      p_owner: options.owner ?? false,
    });
    if (error) throw new Error(error.message);
    // One answer per item, in the order asked.
    const answers = data as {
      cid: string;
      visible: boolean;
      not_shown: string | null;
      state?: unknown;
    }[];
    if (!Array.isArray(answers) || answers.length !== items.length)
      throw new Error("The gate answered a different number of items");
    items.forEach((item, index) => {
      const entry = answers[index]!;
      if (entry?.cid !== item.cid) throw new Error("The gate answered a different item");
      gates.set(gateKey(item.kind, item.cid), {
        visible: entry.visible === true,
        notShown: typeof entry.not_shown === "string" ? entry.not_shown : null,
        ...(typeof entry.state === "string" && STATES.includes(entry.state)
          ? { state: entry.state as MediaState }
          : {}),
      });
    });
  } catch (error) {
    console.error("The picture gate could not answer; others are shown no pictures", error);
    return null;
  }
  return gates;
}

const seen = (gates: Gates, kind: GateKind, cid: string, owner: boolean): Gate =>
  gates?.get(gateKey(kind, cid)) ?? { visible: owner, notShown: null };

/** Of a video's and its poster's states, the one that keeps it from others longest. */
function together(a: MediaState | undefined, b: MediaState | undefined): MediaState | undefined {
  if (!a || !b) return undefined;
  for (const state of ["kept_off", "checking"] as const)
    if (a === state || b === state) return state;
  return "shown";
}

/** A video and its poster stand together: others see them when both may be seen. */
function videoGate(profile: Value, gates: Gates, index: number, owner: boolean): Gate {
  const poster = seen(gates, "poster", pickOwnedBlob(profile, "poster", index).blob.cid, owner);
  const video = seen(gates, "video", pickOwnedBlob(profile, "video", index).blob.cid, owner);
  const state = together(poster.state, video.state);
  return {
    visible: poster.visible && video.visible,
    // a poster kept off says why; otherwise the video's own sentence
    notShown: poster.notShown ?? video.notShown,
    ...(state ? { state } : {}),
  };
}

/** Whether this picture, video or video poster may be served to the viewer. */
export function mayServe(
  profile: Value,
  gates: Gates,
  kind: MediaKind,
  index: number,
  owner: boolean,
): boolean {
  if (owner) return true;
  if (kind === "image")
    return seen(gates, "image", pickOwnedBlob(profile, "image", index).blob.cid, false).visible;
  return videoGate(profile, gates, index, false).visible;
}

/**
 * The gallery's shape. Others get only what they may see, each at the index it has in the record;
 * the owner gets everything, with the fixed sentence on a picture or video that others do not see,
 * and what the check is doing with each (`state`), when the gate says. The description in the record
 * is the member's own text and nobody checked it: only they read it. Others get a text made here with
 * `name`, the name they already see, counted over what they see.
 */
export function pictureManifest(profile: Value, gates: Gates, owner: boolean, name = "") {
  const items = sampleMediaRows(withLegacyLead(profile));
  const entry = (row: { kind: "image" | "video"; position: number; alt: string }) => {
    const gate =
      row.kind === "video"
        ? videoGate(profile, gates, row.position, owner)
        : seen(gates, "image", pickOwnedBlob(profile, "image", row.position).blob.cid, owner);
    if (!owner && !gate.visible) return null;
    return {
      index: row.position,
      alt: row.alt,
      ...(owner && gate.notShown ? { notShown: gate.notShown } : {}),
      ...(owner && gate.state ? { state: gate.state } : {}),
    };
  };
  const list = (kind: "image" | "video") =>
    items
      .filter((row) => row.kind === kind)
      .map(entry)
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .map((item, shown) => {
        if (owner) return item;
        const what = `${kind === "image" ? "Picture" : "Video"} ${shown + 1}`;
        return { ...item, alt: name ? `${what} of ${name}` : what };
      });
  return { images: list("image"), videos: list("video") };
}

/** The image or poster slot the record names this cid in; undefined for any other blob. */
export const namedPicture = (profile: Value, cid: string): GateItem | undefined =>
  pictureItems(profile).find((item) => item.cid === cid);

/** The video slot the record names this cid in; undefined for any other blob, a poster included. */
export const namedVideo = (profile: Value, cid: string): GateItem | undefined =>
  slots(profile, ["video"]).find((item) => item.cid === cid);
