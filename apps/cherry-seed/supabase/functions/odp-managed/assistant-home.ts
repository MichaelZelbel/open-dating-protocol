import { zipSync, strToU8 } from "npm:fflate@0.8.3";
import { assertPublicDns, labMode, publicAddress } from "../odp-bind/security.ts";
import { pinnedGet, type PinnedConnect } from "./pinned-get.ts";

export type Value = Record<string, unknown>;
export const MAX_IMAGES = 12;
export const MAX_VIDEOS = 3;
export const MAX_IMAGE_BYTES = 1024 * 1024;
export const MAX_VIDEO_BYTES = 16 * 1024 * 1024;

const text = (value: unknown, fallback = "") => (typeof value === "string" ? value : fallback);
const list = (value: unknown) => (Array.isArray(value) ? value : []);
const term = (value: string, normalized = false) => ({
  value: normalized ? value.replaceAll("_", "-") : value,
});

export async function stableMemberKey(id: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id)),
  );
  return "c-" + [...digest.slice(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function portableRecords(state: Value, personId: string, did: string, space: string) {
  const households = list(state.households) as Value[];
  const listings = list(state.listings) as Value[];
  const household = households.find((item) =>
    list(item.people).some((person) => (person as Value).id === personId),
  );
  if (!household) throw new Error("The profile account was not created");
  const ownListing = listings.find(
    (item) => item.household_id === household.id && item.status !== "retired",
  );
  if (!ownListing) throw new Error("The profile listing was not created");
  const people = await Promise.all(
    (list(household.people) as Value[]).map(async (person) => ({
      memberKey: await stableMemberKey(text(person.id)),
      name: text(person.name).slice(0, 80),
      ...(Number(person.age) >= 18 ? { age: Number(person.age) } : {}),
      genders: (list(person.genders) as string[]).map((value) => term(value)),
      boundaries: (list(person.boundaries) as string[]).map((value) => term(value)),
      interests: (list(person.interests) as string[]).map((value) => term(value)),
    })),
  );
  const profile: Value = {
    $type: "com.opendatingprotocol.profile",
    kind: text(household.kind, "single"),
    displayName: text(household.display_name).slice(0, 160),
    about: text(household.about).slice(0, 2000),
    people,
    ...(text(household.home_base) ? { homeBase: text(household.home_base).slice(0, 160) } : {}),
  };
  const profileUri = `${space}/${did}/com.opendatingprotocol.profile/self`;
  const listing: Value = {
    $type: "com.opendatingprotocol.listing",
    profile: profileUri,
    createdBy: "https://cherishly.love",
    headline: text(ownListing.headline).slice(0, 160),
    note: text(ownListing.note).slice(0, 800),
    meet: (list(ownListing.meet) as string[]).map((value) => term(value)),
    coupleMix: (list(ownListing.couple_mix) as string[]).map((value) => term(value, true)),
    openTo: (list(ownListing.open_to) as string[]).map((value) => term(value, true)),
    where: (list(ownListing.where) as string[]).map((value) => term(value, true)),
    boundaries: (list(ownListing.boundaries) as string[]).map((value) => term(value)),
    timing: ownListing.when ?? { kind: "open" },
    status: ownListing.status ?? "on",
    createdAt: ownListing.created_at ?? new Date().toISOString(),
    ...(text(ownListing.city) ? { city: text(ownListing.city).slice(0, 160) } : {}),
    ...(Number(ownListing.radius_km) > 0 ? { radiusKm: Number(ownListing.radius_km) } : {}),
    ...(text(ownListing.other_vr) ? { otherVr: text(ownListing.other_vr).slice(0, 160) } : {}),
    ...(text(ownListing.game) ? { game: text(ownListing.game).slice(0, 160) } : {}),
  };
  return { household, ownListing, profile, listing, ownerMemberKey: await stableMemberKey(personId) };
}

export function newTid(now = Date.now()): string {
  const alphabet = "234567abcdefghijklmnopqrstuvwxyz";
  let value =
    ((BigInt(now) * 1000n) << 10n) | BigInt(crypto.getRandomValues(new Uint16Array(1))[0]! & 1023);
  let out = "";
  for (let i = 0; i < 13; i++) {
    out = alphabet[Number(value & 31n)] + out;
    value >>= 5n;
  }
  return out;
}

function dataSource(value: string): { mime: string; bytes: Uint8Array } | null {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(value);
  if (!match) return null;
  const raw = atob(match[2]!.replaceAll(/\s/g, ""));
  return { mime: match[1]!.toLowerCase(), bytes: Uint8Array.from(raw, (c) => c.charCodeAt(0)) };
}

/** How readSource reaches the network; the tests replace both. */
export type MediaNet = {
  lookup?: (name: string, type: "A" | "AAAA") => Promise<string[]>;
  connect?: PinnedConnect;
};

export async function readSource(
  source: unknown,
  allowed: string[],
  maximum: number,
  net: MediaNet = {},
): Promise<{ mime: string; bytes: Uint8Array }> {
  if (typeof source !== "string" || !source)
    throw new Error("Give an https or base64 media address.");
  if (source.startsWith("data:") && source.length > Math.ceil((maximum * 4) / 3) + 256)
    throw new Error("That media file is too large.");
  if (!source.startsWith("data:") && source.length > 4096)
    throw new Error("That media address is too long.");
  const inline = dataSource(source);
  if (inline) {
    if (!allowed.includes(inline.mime) || inline.bytes.length < 1 || inline.bytes.length > maximum)
      throw new Error("That media file has the wrong type or size.");
    return inline;
  }
  const url = new URL(source);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    url.hash ||
    // a name, never an address: the address is what the check below finds for the name
    /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) ||
    url.hostname.startsWith("[")
  )
    throw new Error("Use a safe https media address.");
  if (labMode()) return await fetchInLab(url, allowed, maximum);
  // The name is resolved once, every address it has must be public, and the connection goes to the
  // address that was checked, with TLS checked for the name (pinned-get.ts says why not fetch).
  const address = await publicAddress(url.hostname, net.lookup);
  const response = await pinnedGet(url, address, {
    timeoutMs: 10_000,
    ...(net.connect ? { connect: net.connect } : {}),
  }).catch(() => {
    throw new Error("That media file could not be used.");
  });
  try {
    const mime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    const length = Number(response.headers.get("content-length") ?? 0);
    // anything but a 2xx answer is refused, a redirect included: it is never followed
    if (
      response.status < 200 ||
      response.status > 299 ||
      !allowed.includes(mime) ||
      length > maximum
    )
      throw new Error("That media file could not be used.");
    const bytes = await response.body(maximum).catch((error) => {
      throw new Error(
        error instanceof Error && error.message === "too large"
          ? "That media file is too large."
          : "That media file could not be read.",
      );
    });
    if (!bytes.length) throw new Error("That media file is empty.");
    return { mime, bytes };
  } finally {
    response.close();
  }
}

/** The closed lab (ODP_LAB_MODE) has its own names and network, so it keeps plain fetch. */
async function fetchInLab(
  url: URL,
  allowed: string[],
  maximum: number,
): Promise<{ mime: string; bytes: Uint8Array }> {
  await assertPublicDns(url.hostname);
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  const mime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  const length = Number(response.headers.get("content-length") ?? 0);
  if (!response.ok || !allowed.includes(mime) || length > maximum)
    throw new Error("That media file could not be used.");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("That media file could not be read.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maximum) {
      await reader.cancel();
      throw new Error("That media file is too large.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  if (!size) throw new Error("That media file is empty.");
  return { mime, bytes };
}

export function imageDimensions(
  bytes: Uint8Array,
  mime: string,
): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mime === "image/png" && bytes.length >= 24 && view.getUint32(0) === 0x89504e47)
    return { width: view.getUint32(16), height: view.getUint32(20) };
  if (mime === "image/jpeg" && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) {
        at++;
        continue;
      }
      const marker = bytes[at + 1]!;
      if (
        [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(
          marker,
        )
      )
        return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
      const length = view.getUint16(at + 2);
      if (length < 2) break;
      at += 2 + length;
    }
  }
  if (
    mime === "image/webp" &&
    bytes.length >= 30 &&
    new TextDecoder().decode(bytes.slice(0, 4)) === "RIFF"
  ) {
    const kind = new TextDecoder().decode(bytes.slice(12, 16));
    if (kind === "VP8X")
      return {
        width: 1 + bytes[24]! + (bytes[25]! << 8) + (bytes[26]! << 16),
        height: 1 + bytes[27]! + (bytes[28]! << 8) + (bytes[29]! << 16),
      };
    if (kind === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a)
      return {
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      };
    if (kind === "VP8L" && bytes[20] === 0x2f)
      return {
        width: 1 + bytes[21]! + ((bytes[22]! & 0x3f) << 8),
        height: 1 + (bytes[22]! >> 6) + (bytes[23]! << 2) + ((bytes[24]! & 0x0f) << 10),
      };
  }
  throw new Error("That picture could not be read.");
}

export function requireSquare(bytes: Uint8Array, mime: string): void {
  const { width, height } = imageDimensions(bytes, mime);
  if (!width || width !== height) throw new Error("Profile pictures must be square.");
}

function readVint(bytes: Uint8Array, at: number): { value: number; length: number } | null {
  const first = bytes[at];
  if (first === undefined || first === 0) return null;
  let mask = 0x80;
  let length = 1;
  while (!(first & mask) && length <= 8) {
    mask >>= 1;
    length++;
  }
  if (length > 8 || at + length > bytes.length) return null;
  let value = first & (mask - 1);
  for (let i = 1; i < length; i++) value = value * 256 + bytes[at + i]!;
  return { value, length };
}

/** Reads the container's duration; a caller-supplied number is never trusted as the limit check. */
export function videoDurationMs(bytes: Uint8Array, mime: string): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mime === "video/mp4") {
    for (let i = 4; i + 36 <= bytes.length; i++) {
      if (
        bytes[i] !== 0x6d ||
        bytes[i + 1] !== 0x76 ||
        bytes[i + 2] !== 0x68 ||
        bytes[i + 3] !== 0x64
      )
        continue;
      const version = bytes[i + 4];
      const scaleAt = version === 1 ? i + 24 : i + 16;
      const durationAt = version === 1 ? i + 28 : i + 20;
      if (durationAt + (version === 1 ? 8 : 4) > bytes.length) break;
      const scale = view.getUint32(scaleAt);
      const duration =
        version === 1 ? Number(view.getBigUint64(durationAt)) : view.getUint32(durationAt);
      if (scale && duration) return (duration * 1000) / scale;
    }
  }
  if (mime === "video/webm") {
    let scale = 1_000_000;
    for (let i = 0; i + 5 < bytes.length; i++) {
      if (bytes[i] === 0x2a && bytes[i + 1] === 0xd7 && bytes[i + 2] === 0xb1) {
        const size = readVint(bytes, i + 3);
        if (
          size &&
          size.value > 0 &&
          size.value <= 8 &&
          i + 3 + size.length + size.value <= bytes.length
        ) {
          scale = 0;
          for (let j = 0; j < size.value; j++)
            scale = scale * 256 + bytes[i + 3 + size.length + j]!;
        }
      }
      if (bytes[i] === 0x44 && bytes[i + 1] === 0x89) {
        const size = readVint(bytes, i + 2);
        if (
          !size ||
          ![4, 8].includes(size.value) ||
          i + 2 + size.length + size.value > bytes.length
        )
          continue;
        const at = i + 2 + size.length;
        const duration = size.value === 4 ? view.getFloat32(at) : view.getFloat64(at);
        if (Number.isFinite(duration) && duration > 0) return (duration * scale) / 1_000_000;
      }
    }
  }
  throw new Error("That video's duration could not be read.");
}

export function mediaView(profile: Value) {
  const images = list(profile.images) as Value[];
  const videos = list(profile.videos) as Value[];
  const ref = (item: Value, field: string) =>
    ((item[field] as Value | undefined)?.ref as Value | undefined)?.["$link"] ?? null;
  return {
    ok: true,
    pictures: images.map((item, index) => ({
      index,
      kind: text(item.kind, "photo").replaceAll("-", "_"),
      alt: text(item.alt),
      cid: ref(item, "image"),
    })),
    videos: videos.map((item, index) => ({
      index,
      alt: text(item.alt),
      duration_ms: Number(item.durationMs),
      cid: ref(item, "video"),
      poster_cid: ref(item, "poster"),
    })),
  };
}

export function writeMedia(profile: Value, images: Value[], videos: Value[]): Value {
  if (images.length > MAX_IMAGES || videos.length > MAX_VIDEOS)
    throw new Error("The profile gallery is full.");
  if (!images.length && videos.length) throw new Error("Keep a picture with profile videos.");
  const next = { ...profile };
  if (images.length) {
    next.images = images;
    next.picture = images[0]!.image;
    next.pictureKind = images[0]!.kind ?? "photo";
  } else {
    delete next.images;
    delete next.picture;
    delete next.pictureKind;
  }
  if (videos.length) next.videos = videos;
  else delete next.videos;
  return next;
}

export function move<T>(items: T[], from: number, to: number): T[] {
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    to < 0 ||
    from >= items.length ||
    to >= items.length
  )
    throw new Error("Choose an existing media position.");
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

function collectBlobs(value: unknown, found: Map<string, { mime: string; size: number }>) {
  if (Array.isArray(value)) return value.forEach((item) => collectBlobs(item, found));
  if (!value || typeof value !== "object") return;
  const item = value as Value;
  if (
    item.$type === "blob" &&
    typeof (item.ref as Value | undefined)?.["$link"] === "string" &&
    typeof item.mimeType === "string" &&
    typeof item.size === "number"
  ) {
    found.set((item.ref as Value)["$link"] as string, { mime: item.mimeType, size: item.size });
    return;
  }
  Object.values(item).forEach((child) => collectBlobs(child, found));
}

export async function backupZip(
  profile: Value,
  listings: Value[],
  getBlob: (cid: string) => Promise<Uint8Array>,
  did: string,
  space: string,
) {
  const blobs = new Map<string, { mime: string; size: number }>();
  collectBlobs(profile, blobs);
  listings.forEach((item) => collectBlobs(item, blobs));
  const files: Record<string, Uint8Array> = {
    "profile.json": strToU8(JSON.stringify(profile, null, 2)),
    "listings.json": strToU8(JSON.stringify(listings, null, 2)),
    "manifest.json": strToU8(
      JSON.stringify(
        { did, space, exportedAt: new Date().toISOString(), blobs: [...blobs.entries()] },
        null,
        2,
      ),
    ),
    "README.txt": strToU8("Open Dating Protocol profile export. Keep this archive private.\n"),
  };
  for (const [cid, meta] of blobs) {
    const bytes = await getBlob(cid);
    if (bytes.length !== meta.size) throw new Error("A profile media item was incomplete");
    files[`blobs/${cid}`] = bytes;
  }
  return zipSync(files, { level: 0 });
}
