import { requireOwnerSpace, restoreSpace } from "./auth";
import { refreshPortableProjection } from "./bridge";
import { squareOrFail } from "@/lib/cherishly/api";
import type { RecordValue } from "./space";
import { accountShut } from "./own-account";
import type { PictureKind } from "@/lib/cherishly/api";
import { kindOfNewPicture } from "./main-picture";

export const MAX_GALLERY_IMAGES = 12;
export const MAX_GALLERY_VIDEOS = 3;
// The current host advertises 16 MiB, matching the protocol record limit.
export const MAX_PDS_BLOB_BYTES = 16 * 1024 * 1024;

export type GalleryImage = { record: RecordValue; url: string };
export type GalleryVideo = { record: RecordValue; poster: string };
export type GallerySnapshot = { images: RecordValue[]; videos: RecordValue[] };

const cidOf = (value: unknown): string | null => {
  if (!value || typeof value !== "object") return null;
  const ref = (value as RecordValue)["ref"];
  return ref && typeof ref === "object" && typeof (ref as RecordValue)["$link"] === "string"
    ? (ref as RecordValue)["$link"] as string : null;
};

/**
 * Read existing media before editing it, including the video posters shown as thumbnails. An account that
 * holds no profile yet, or no more, has an empty gallery: saving the profile writes it.
 */
export async function readGallery(): Promise<{ snapshot: GallerySnapshot; images: GalleryImage[]; videos: GalleryVideo[] }> {
  const connection = await restoreSpace();
  if (!connection) throw new Error(accountShut("Your gallery is unavailable right now."));
  const record = (await connection.space.getProfile(connection.did)) ?? {};
  const images = Array.isArray(record["images"]) ? record["images"] as RecordValue[] : [];
  const videos = Array.isArray(record["videos"]) ? record["videos"] as RecordValue[] : [];
  const urls: string[] = [];
  try {
    const imageViews: GalleryImage[] = [];
    for (const item of images) {
      const cid = cidOf(item["image"]);
      let url = "";
      if (cid) try { url = URL.createObjectURL(await connection.space.getBlob(connection.did, cid)); urls.push(url); }
      catch { /* Keep the record visible so its owner can remove a broken image. */ }
      imageViews.push({ record: item, url });
    }
    const videoViews: GalleryVideo[] = [];
    for (const item of videos) {
      const cid = cidOf(item["poster"]);
      let poster = "";
      if (cid) try { poster = URL.createObjectURL(await connection.space.getBlob(connection.did, cid)); urls.push(poster); }
      catch { /* Keep the video removable even when its poster is unavailable. */ }
      videoViews.push({ record: item, poster });
    }
    return { snapshot: { images, videos }, images: imageViews, videos: videoViews };
  } catch (error) {
    urls.forEach((url) => URL.revokeObjectURL(url));
    throw error;
  }
}

export function releaseGallery(images: GalleryImage[], videos: GalleryVideo[]): void {
  [...images.map((item) => item.url), ...videos.map((item) => item.poster)]
    .forEach((url) => URL.revokeObjectURL(url));
}

export type GalleryChanges = {
  original?: GallerySnapshot;
  images?: GalleryImage[];
  videos?: GalleryVideo[];
  /** `promote`: the first of newImages is the main picture, ahead of every picture already saved. */
  lead: { blob: Blob | null; remove: boolean; kind: PictureKind; promote?: boolean };
  newImages: File[];
  newVideos: File[];
};

/** Save every gallery edit in one Space record write, after the profile record exists. */
export async function saveGallery(changes: GalleryChanges): Promise<void> {
  const connection = await restoreSpace();
  if (!connection) throw new Error(accountShut("Your gallery is unavailable right now."));
  requireOwnerSpace(connection);
  const record = await connection.space.getProfile(connection.did);
  if (!record) throw new Error("Save your profile before adding media.");
  const currentImages = Array.isArray(record["images"]) ? record["images"] as RecordValue[] : [];
  const currentVideos = Array.isArray(record["videos"]) ? record["videos"] as RecordValue[] : [];
  if (changes.original && (JSON.stringify(currentImages) !== JSON.stringify(changes.original.images) ||
      JSON.stringify(currentVideos) !== JSON.stringify(changes.original.videos)))
    throw new Error("Your gallery changed elsewhere. Reload this page, review it, and save again.");
  const images = changes.images ? changes.images.map((item) => item.record) : [...currentImages];
  const videos = changes.videos ? changes.videos.map((item) => item.record) : [...currentVideos];
  const totalImages = images.length - (changes.lead.remove && images.length ? 1 : 0) +
    (changes.lead.blob && !changes.lead.remove && !images.length ? 1 : 0) + changes.newImages.length;
  if (totalImages > MAX_GALLERY_IMAGES || videos.length + changes.newVideos.length > MAX_GALLERY_VIDEOS)
    throw new Error("Your gallery is full. Remove something before adding more.");
  if (!totalImages && videos.length + changes.newVideos.length) throw new Error("Keep a picture with your videos.");
  if (changes.lead.remove) images.shift();
  if (changes.lead.blob) {
    const image = await connection.space.uploadBlob(changes.lead.blob);
    const item = { image, kind: changes.lead.kind.replaceAll("_", "-"), alt: "Profile picture" };
    if (images.length) images[0] = item;
    else images.push(item);
  }
  // A file that is in the gallery already is not added again: the answer to an earlier save got lost.
  const same = (items: RecordValue[], field: string, blob: unknown) => {
    const cid = cidOf(blob);
    return cid ? items.find((item) => cidOf(item[field]) === cid) : undefined;
  };
  let first: RecordValue | undefined;
  for (const file of changes.newImages) {
    const prepared = await squareOrFail(file);
    if (!prepared.ok) throw new Error(prepared.error);
    const image = await connection.space.uploadBlob(prepared.blob);
    let item = same(images, "image", image);
    if (!item) {
      item = { image, kind: kindOfNewPicture(file).replaceAll("_", "-"), alt: "Profile picture" };
      images.push(item);
    }
    first ??= item;
  }
  if (changes.lead.promote && !changes.lead.blob && first && images[0] !== first) {
    images.splice(images.indexOf(first), 1);
    images.unshift(first);
  }
  // The main picture carries the kind chosen for it; the others keep their own.
  if (images[0]) images[0] = { ...images[0], kind: changes.lead.kind.replaceAll("_", "-") };
  for (const file of changes.newVideos) {
    const durationMs = await videoDurationMs(file);
    const poster = await connection.space.uploadBlob(await videoPoster(file));
    const video = await connection.space.uploadBlob(file);
    if (!same(videos, "video", video)) videos.push({ video, poster, durationMs, alt: "Profile video" });
  }
  const next: RecordValue = { ...record };
  if (images.length) {
    next["images"] = images;
    next["picture"] = images[0]!["image"];
    next["pictureKind"] = images[0]!["kind"] ?? "photo";
  } else { delete next["images"]; delete next["picture"]; delete next["pictureKind"]; }
  if (videos.length) next["videos"] = videos;
  else delete next["videos"];
  if (JSON.stringify(next) !== JSON.stringify(record)) {
    await connection.space.putRawRecord(connection.did, "com.opendatingprotocol.profile", next);
    if (connection.ownerSpace) {
      // The gallery write already succeeded; the scheduled refresh also catches updated covers.
      await refreshPortableProjection(connection).catch(() => {});
    }
  }
}

export async function videoDurationMs(file: File): Promise<number> {
  if (!["video/mp4", "video/webm"].includes(file.type) || file.size > MAX_PDS_BLOB_BYTES)
    throw new Error("Use an MP4 or WebM video under 16 MB.");
  const url = URL.createObjectURL(file);
  try {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.src = url;
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error("That video could not be read."));
    });
    const ms = Math.round(video.duration * 1000);
    if (!Number.isFinite(ms) || ms < 1 || ms > 30000) throw new Error("Videos must be 30 seconds or shorter.");
    return ms;
  } finally { URL.revokeObjectURL(url); }
}

export async function videoPoster(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    video.src = url;
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error("A cover image could not be made from this video."));
    });
    if (!video.videoWidth || !video.videoHeight) throw new Error("A cover image could not be made from this video.");
    await new Promise<void>((resolve, reject) => {
      video.onseeked = () => resolve();
      video.onerror = () => reject(new Error("A cover image could not be made from this video."));
      video.currentTime = Math.min(0.1, video.duration / 2);
    });
    const canvas = document.createElement("canvas");
    canvas.width = Math.min(480, video.videoWidth);
    canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("A cover image could not be made from this video.");
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      (blob) => blob ? resolve(blob) : reject(new Error("A cover image could not be made from this video.")),
      "image/webp", 0.8,
    ));
  } finally { URL.revokeObjectURL(url); }
}
