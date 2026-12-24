// Reading the ten fictional samples' pictures and video back out of their own Space, for anyone
// (SPEC.md §13, docs/open-dating-operations.md).
//
// A sample's media lives in the operator-held AT account that owns it, and Cherishly keeps no copy
// of any of it. A first visitor has no AT account, so nothing in their browser can read those
// blobs. The Edge function reads them with the server's own Space credential instead and hands the
// bytes straight on, holding none of them.
//
// That credential can read every record in the dating Space, a real member's included, so what
// makes this safe is that a request can ask for almost nothing. Everything that decides it is in
// this file and all of it is pure:
//
//   * the only things a request may name are an ordinal from 1 to 10 and a small index. No DID, no
//     CID, no URL and no host ever arrives from outside, so no request can aim the server at
//     another account's media or at a server of the caller's choosing.
//   * the ordinal is resolved against the server-side allowlist (public.odp_sample_sources) and
//     refused unless that row's link is active and its profile carries the fictional-example mark.
//   * what is served is the blob the owner-held record itself declares at that index, with the
//     MIME type and size that record declares, inside the Lexicon's own bounds.
//
// Every refusal on the public path is a 404 in the same words, so nothing in an answer tells a
// caller apart a number that is not a sample from one whose source is not readable.

import { capText } from "./caps.ts";
import { SAMPLE_COUNT, sampleDid } from "./samples.ts";

export const PROFILE_TYPE = "com.opendatingprotocol.profile";
export const IMAGE_MIME = ["image/webp", "image/jpeg", "image/png"];
export const VIDEO_MIME = ["video/mp4", "video/webm"];
/** The Lexicon's own bounds (com.opendatingprotocol.profile). */
export const MAX_IMAGES = 12;
export const MAX_VIDEOS = 3;
export const MAX_IMAGE_BYTES = 1024 * 1024;
export const MAX_VIDEO_BYTES = 16 * 1024 * 1024;
export const MAX_DURATION_MS = 30000;
export const MAX_ALT = 300;

export const NOT_A_SAMPLE = "No fictional sample profile has that picture";

export class MediaRefusal extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export type PictureKind = "photo" | "avatar" | "game_character";
export type MediaKind = "image" | "video" | "poster";
/** One picture or video of one sample, named the only way a request may name it. */
export type MediaTarget = { ordinal: number; kind: MediaKind; index: number };
export type MediaPath = { manifest: true } | MediaTarget;

type Value = Record<string, unknown>;

/** Cut by characters, never inside one (caps.ts). */
const text = (value: unknown, limit = MAX_ALT): string => capText(value, limit);

function wholeNumber(value: string | undefined): number | null {
  // Exactly the digits, so "01", "1.0", "+1", "1e1" and " 1" are all refused rather than read.
  if (!value || !/^(0|[1-9][0-9]?)$/.test(value)) return null;
  return Number(value);
}

/**
 * What a public GET is asking for, or null when it is not one of the four shapes this path has.
 * Nothing else in the request body or query is read, and no part of the path is ever used as a
 * host, a DID or a CID.
 */
export function readMediaPath(pathname: string): MediaPath | null {
  const parts = pathname.split("/").filter((part) => part.length > 0);
  const own = parts.lastIndexOf("odp-bind");
  const rest = own < 0 ? parts : parts.slice(own + 1);
  if (rest[0] !== "sample-media") return null;
  if (rest.length === 1) return { manifest: true };
  if (rest.length !== 4) return null;
  const ordinal = wholeNumber(rest[1]);
  if (ordinal === null || ordinal < 1 || ordinal > SAMPLE_COUNT) return null;
  const kind = rest[2];
  if (kind !== "image" && kind !== "video" && kind !== "poster") return null;
  const index = wholeNumber(rest[3]);
  if (index === null || index >= (kind === "image" ? MAX_IMAGES : MAX_VIDEOS)) return null;
  return { ordinal, kind, index };
}

export type SampleRow = { ordinal: number; household_id: string; did: string };
export type LinkRow = { did: string; active: boolean };
export type HouseholdRow = { example: boolean };

/**
 * The one gate that decides a sample's media may be read by anybody at all: the allowlist holds
 * that ordinal, it holds the DID the ordinal is bound to, its link is active and points at that
 * same DID, and the profile is marked as a fictional example. Anything else is not a sample, and a
 * real person's Space media can never pass it.
 */
export function allowSampleRead(
  ordinal: number,
  source: SampleRow | null | undefined,
  link: LinkRow | null | undefined,
  household: HouseholdRow | null | undefined,
): { did: string; householdId: string } {
  if (!source || source.ordinal !== ordinal) throw new MediaRefusal(404, NOT_A_SAMPLE);
  if (source.did !== sampleDid(ordinal)) throw new MediaRefusal(404, NOT_A_SAMPLE);
  if (!link || !link.active || link.did !== source.did) throw new MediaRefusal(404, NOT_A_SAMPLE);
  if (!household?.example) throw new MediaRefusal(404, NOT_A_SAMPLE);
  return { did: source.did, householdId: source.household_id };
}

export type DeclaredBlob = { cid: string; mime: string; size: number };
export type Picked = { blob: DeclaredBlob; alt: string; kind: PictureKind };

function pictureKind(value: unknown): PictureKind {
  if (value === "avatar") return "avatar";
  if (value === "game-character") return "game_character";
  return "photo";
}

/**
 * One blob exactly as the owner-held record declares it. The CID is read from that record and
 * never from a request, and it still has to look like a CID before it travels to the AT host.
 */
function declaredBlob(value: unknown, mimes: string[], maxBytes: number): DeclaredBlob {
  const blob = value as Value | undefined;
  const ref = blob?.["ref"] as Value | undefined;
  const cid = typeof ref?.["$link"] === "string" ? ref["$link"] : "";
  const mime = typeof blob?.["mimeType"] === "string" ? blob["mimeType"] : "";
  const size = typeof blob?.["size"] === "number" ? blob["size"] : 0;
  if (!/^b[a-z2-7]{30,120}$/.test(cid) && !/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(cid))
    throw new MediaRefusal(404, NOT_A_SAMPLE);
  if (!mimes.includes(mime)) throw new MediaRefusal(404, NOT_A_SAMPLE);
  if (!Number.isInteger(size) || size <= 0 || size > maxBytes)
    throw new MediaRefusal(404, NOT_A_SAMPLE);
  return { cid, mime, size };
}

/** The declared gallery, or nothing. A list longer than the Lexicon allows is not read at all. */
function gallery(value: unknown, max: number): Value[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) throw new MediaRefusal(404, NOT_A_SAMPLE);
  return value.filter((item): item is Value => Boolean(item) && typeof item === "object");
}

function duration(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_DURATION_MS)
    throw new MediaRefusal(404, NOT_A_SAMPLE);
  return value as number;
}

/**
 * The one blob this request may have, read out of the profile record that was just fetched from
 * the sample's own Space. An index past what the record declares is simply not there.
 */
export function pickSampleBlob(profile: Value, kind: MediaKind, index: number): Picked {
  if (profile["$type"] !== PROFILE_TYPE) throw new MediaRefusal(404, NOT_A_SAMPLE);
  if (kind === "image") {
    const item = gallery(profile["images"], MAX_IMAGES)[index];
    if (!item) throw new MediaRefusal(404, NOT_A_SAMPLE);
    return {
      blob: declaredBlob(item["image"], IMAGE_MIME, MAX_IMAGE_BYTES),
      alt: text(item["alt"]) || "Profile picture",
      kind: pictureKind(item["kind"]),
    };
  }
  const item = gallery(profile["videos"], MAX_VIDEOS)[index];
  if (!item) throw new MediaRefusal(404, NOT_A_SAMPLE);
  duration(item["durationMs"]);
  if (kind === "poster")
    return {
      blob: declaredBlob(item["poster"], IMAGE_MIME, MAX_IMAGE_BYTES),
      alt: text(item["alt"]) || "Profile video",
      kind: "photo",
    };
  return {
    blob: declaredBlob(item["video"], VIDEO_MIME, MAX_VIDEO_BYTES),
    alt: text(item["alt"]) || "Profile video",
    kind: "photo",
  };
}

/** One row of public.odp_sample_media: the shape of the gallery, never a byte of it. */
export type MediaRow = {
  kind: "image" | "video";
  position: number;
  picture_kind: PictureKind;
  alt: string;
  duration_ms: number | null;
};

/**
 * What the sample's record says its gallery holds, for the index Cherishly keeps so a visitor knows
 * what to ask for. One unreadable picture is left out and the rest still travels, which is why each
 * entry carries the index it was found at rather than its place in this list.
 */
export function sampleMediaRows(profile: Value): MediaRow[] {
  if (profile["$type"] !== PROFILE_TYPE) return [];
  const rows: MediaRow[] = [];
  let images: Value[] = [];
  let videos: Value[] = [];
  try {
    images = gallery(profile["images"], MAX_IMAGES);
  } catch {
    images = [];
  }
  try {
    videos = gallery(profile["videos"], MAX_VIDEOS);
  } catch {
    videos = [];
  }
  for (let index = 0; index < images.length; index++) {
    try {
      const picked = pickSampleBlob(profile, "image", index);
      rows.push({
        kind: "image",
        position: index,
        picture_kind: picked.kind,
        alt: picked.alt,
        duration_ms: null,
      });
    } catch {
      /* One picture the record declares badly is left out; the others still show. */
    }
  }
  for (let index = 0; index < videos.length; index++) {
    try {
      pickSampleBlob(profile, "video", index);
      const picked = pickSampleBlob(profile, "poster", index);
      rows.push({
        kind: "video",
        position: index,
        picture_kind: "photo",
        alt: picked.alt,
        duration_ms: duration((videos[index] as Value)["durationMs"]),
      });
    } catch {
      /* A video without a readable source or poster is left out. */
    }
  }
  return rows;
}

export type ManifestSample = {
  ordinal: number;
  householdId: string;
  images: { index: number; kind: PictureKind; alt: string }[];
  videos: { index: number; alt: string; durationMs: number }[];
};

/**
 * The public manifest: how many pictures and videos each live sample has, at which index, with
 * which kind and alt text. Counts and words only, so a visitor knows what to ask for. A sample
 * whose source is not active, or whose profile lost its fictional-example mark, is not in it.
 */
export function buildManifest(
  sources: SampleRow[],
  links: Map<string, LinkRow>,
  households: Map<string, HouseholdRow>,
  media: Map<string, MediaRow[]>,
): { samples: ManifestSample[] } {
  const samples: ManifestSample[] = [];
  for (const source of [...sources].sort((a, b) => a.ordinal - b.ordinal)) {
    try {
      allowSampleRead(
        source.ordinal,
        source,
        links.get(source.household_id),
        households.get(source.household_id),
      );
    } catch {
      continue;
    }
    const rows = media.get(source.household_id) ?? [];
    samples.push({
      ordinal: source.ordinal,
      householdId: source.household_id,
      images: rows
        .filter((row) => row.kind === "image" && row.position < MAX_IMAGES)
        .map((row) => ({ index: row.position, kind: row.picture_kind, alt: text(row.alt) })),
      videos: rows
        .filter((row) => row.kind === "video" && row.position < MAX_VIDEOS)
        .map((row) => ({
          index: row.position,
          alt: text(row.alt),
          durationMs: row.duration_ms ?? 0,
        })),
    });
  }
  return { samples };
}

export type Span = { start: number; end: number };

/**
 * A browser's byte range, so a video can be played and scrubbed. One range only, and it has to fit
 * inside what was read; anything else is refused rather than guessed at.
 */
export function readRange(header: string | null | undefined, size: number): Span | null {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2]))
    throw new MediaRefusal(416, "That byte range cannot be served");
  let start: number;
  let end: number;
  if (!match[1]) {
    const length = Number(match[2]);
    if (!Number.isSafeInteger(length) || length <= 0)
      throw new MediaRefusal(416, "That byte range cannot be served");
    start = Math.max(0, size - length);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size)
    throw new MediaRefusal(416, "That byte range cannot be served");
  return { start, end: Math.min(end, size - 1) };
}
