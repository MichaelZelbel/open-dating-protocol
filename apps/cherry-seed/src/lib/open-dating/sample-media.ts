// The fictional samples' gallery in Cherishly. Their profile words and listings still come from
// their operator-held Space records; the illustration on each sample card is bundled with the app.
//
// The sample accounts also have protocol test media in their Space records. The public read-through
// endpoint below remains available, but Cherishly's sample screens use the original bundled art.
// Real members' pictures still come only from their own Space records.
//
// Nothing here names a DID, a content address or a host. Each address carries the sample's number
// and the place of the picture in its own gallery, and the server resolves the rest from its
// allowlist, which is why no address built here can ever reach a real person's media.
import { backendUrl } from "@/lib/cherishly/client";
import type { Household, PictureKind, SampleGallery } from "@/protocol/types";

// These are the original 800px portraits from the in-memory demo. The operator-held sample
// accounts currently carry 64px protocol test patterns, which look broken when enlarged in Browse.
// Stable household IDs are assigned only to the ten allowlisted fictional accounts. Priya has no
// art on purpose: her sample demonstrates a profile without a picture.
const SAMPLE_ART: Record<string, { url: string; kind: PictureKind; alt: string } | null> = {
  hh_odp_sample_01: { url: "/images/people/sam-alex.webp", kind: "avatar", alt: "Fictional portrait of Sam and Alex" },
  hh_odp_sample_02: { url: "/images/people/mara-jonas.webp", kind: "photo", alt: "Fictional portrait of Mara and Jonas" },
  hh_odp_sample_03: { url: "/images/people/kit.webp", kind: "avatar", alt: "Fictional portrait of Kit" },
  hh_odp_sample_04: { url: "/images/people/sol.webp", kind: "photo", alt: "Fictional portrait of Sol" },
  hh_odp_sample_05: { url: "/images/people/rook-wren.webp", kind: "game_character", alt: "Fictional portrait of Rook and Wren" },
  hh_odp_sample_06: { url: "/images/people/theo.webp", kind: "photo", alt: "Fictional portrait of Theo" },
  hh_odp_sample_07: { url: "/images/people/juniper.webp", kind: "avatar", alt: "Fictional portrait of Juniper" },
  hh_odp_sample_08: { url: "/images/people/ade-lina-mo.webp", kind: "photo", alt: "Fictional portrait of Ade, Lina and Mo" },
  hh_odp_sample_09: { url: "/images/people/nyx.webp", kind: "game_character", alt: "Fictional portrait of Nyx" },
  hh_odp_sample_10: null,
};

const PATH = "/functions/v1/odp-bind/sample-media";
const KINDS: PictureKind[] = ["photo", "avatar", "game_character"];

type ManifestImage = { index: number; kind: PictureKind; alt: string };
type ManifestVideo = { index: number; alt: string; durationMs: number };
type ManifestSample = {
  ordinal: number;
  householdId: string;
  images: ManifestImage[];
  videos: ManifestVideo[];
};

/**
 * Where this Cherishly reads the samples' media from: its own backend, the one every other request
 * goes to (`backendUrl()`), so the two can never drift apart. "" when there is none.
 */
export function sampleMediaBase(): string {
  return /^https?:\/\//.test(backendUrl()) ? backendUrl().replace(/\/+$/, "") : "";
}

export function sampleMediaUrl(
  base: string,
  ordinal: number,
  kind: "image" | "video" | "poster",
  index: number,
): string {
  return `${base}${PATH}/${ordinal}/${kind}/${index}`;
}

const text = (value: unknown, limit = 300): string =>
  typeof value === "string" ? value.slice(0, limit) : "";
const whole = (value: unknown, max: number): number | null =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) < max
    ? (value as number)
    : null;

/**
 * What the server said each live sample's gallery holds, turned into addresses. Anything in the
 * answer that is not one of the ten samples, or not a place a gallery can have, is dropped rather
 * than shown: the manifest says how many pictures there are, never where they come from.
 */
export function readSampleManifest(body: unknown, base: string): Map<string, SampleGallery> {
  const found = new Map<string, SampleGallery>();
  if (!base) return found;
  const samples = (body as { samples?: unknown } | null)?.samples;
  if (!Array.isArray(samples)) return found;
  for (const entry of samples as ManifestSample[]) {
    if (!entry || typeof entry !== "object") continue;
    const ordinal = whole(entry.ordinal, 11);
    if (ordinal === null || ordinal < 1) continue;
    const householdId = text(entry.householdId, 80);
    if (!householdId) continue;
    const images = (Array.isArray(entry.images) ? entry.images : []).flatMap((item) => {
      const index = whole(item?.index, 12);
      if (index === null) return [];
      return [
        {
          url: sampleMediaUrl(base, ordinal, "image", index),
          alt: text(item.alt) || "Profile picture",
          kind: KINDS.includes(item?.kind) ? item.kind : "photo",
        },
      ];
    });
    const videos = (Array.isArray(entry.videos) ? entry.videos : []).flatMap((item) => {
      const index = whole(item?.index, 3);
      if (index === null) return [];
      return [
        {
          url: sampleMediaUrl(base, ordinal, "video", index),
          poster: sampleMediaUrl(base, ordinal, "poster", index),
          alt: text(item.alt) || "Profile video",
          duration_ms: whole(item?.durationMs, 30001) ?? 0,
        },
      ];
    });
    found.set(householdId, { images, videos });
  }
  return found;
}

/** Reads the protocol gallery manifest for consumers of the public read-through endpoint. */
export async function fetchSampleMedia(
  base = sampleMediaBase(),
  get: typeof fetch = fetch,
): Promise<Map<string, SampleGallery>> {
  if (!base) return new Map();
  try {
    const response = await get(`${base}${PATH}`, { headers: { accept: "application/json" } });
    if (!response.ok) return new Map();
    return readSampleManifest(await response.json(), base);
  } catch (error) {
    console.warn("The fictional samples' pictures could not be read", error);
    return new Map();
  }
}

/** Gives an allowlisted fictional sample its original illustration on the card and full page. */
export function withSampleMedia(
  households: Household[],
  media: Map<string, SampleGallery> = new Map(),
): Household[] {
  return households.map((h) => {
    if (!h.sample) return h;
    if (h.example && Object.hasOwn(SAMPLE_ART, h.id) && !h.picture) {
      const art = SAMPLE_ART[h.id];
      if (!art) return { ...h, sample_media: { images: [], videos: [] } };
      const gallery: SampleGallery = { images: [art], videos: [] };
      return { ...h, picture: art.url, picture_kind: art.kind, sample_media: gallery };
    }
    const own = media.get(h.id);
    if (!own) return h;
    const lead = own.images[0];
    return {
      ...h,
      sample_media: own,
      ...(h.picture || !lead ? {} : { picture: lead.url, picture_kind: lead.kind }),
    };
  });
}
