import { backendKey, backendUrl, db } from "@/lib/cherishly/client";

type MediaKind = "image" | "video" | "poster";
/** What the check is doing with a picture or video: waiting, passed, or not passed. */
export type MediaState = "checking" | "shown" | "kept_off";
const STATES: readonly string[] = ["checking", "shown", "kept_off"];
/** notShown (a fixed sentence) and state are sent only to the profile's owner. */
export type MediaEntry = { index: number; alt: string; notShown?: string; state?: MediaState };
type OwnerGallery = { images: MediaEntry[]; videos: MediaEntry[] };

async function mediaRequest(
  householdId: string,
  target?: { kind: MediaKind; index: number },
  signal?: AbortSignal,
) {
  const { data } = await db().auth.getSession();
  if (!data.session) return null;
  const response = await fetch(`${backendUrl()}/functions/v1/odp-bind`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${data.session.access_token}`,
      apikey: backendKey(),
      "content-type": "application/json",
    },
    body: JSON.stringify({ operation: "ownerMedia", householdId, ...target }),
    redirect: "error",
    cache: "no-store",
    ...(signal ? { signal } : {}),
  });
  if (response.status === 404 || response.status === 401 || response.status === 403) return null;
  if (response.status === 429) {
    const reply = (await response.json().catch(() => null)) as { error?: unknown } | null;
    if (typeof reply?.error === "string") throw new Error(reply.error);
  }
  if (!response.ok) throw new Error("This gallery could not be loaded. Try again in a moment.");
  return response;
}

function entries(value: unknown, maximum: number): MediaEntry[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, maximum)
    .filter(
      (item): item is MediaEntry =>
        item &&
        Number.isInteger(item.index) &&
        item.index >= 0 &&
        item.index < maximum &&
        typeof item.alt === "string" &&
        (item.notShown === undefined ||
          (typeof item.notShown === "string" && item.notShown.length <= 300)),
    )
    .map(({ state, ...item }) =>
      typeof state === "string" && STATES.includes(state)
        ? { ...item, state: state as MediaState }
        : item,
    );
}

/** A viewer receives only authorized gallery slots, with no Space reader credential. */
export async function readOwnerGallery(
  householdId: string,
  signal?: AbortSignal,
): Promise<OwnerGallery | null> {
  const response = await mediaRequest(householdId, undefined, signal);
  if (!response) return null;
  const value = (await response.json()) as Partial<OwnerGallery>;
  return { images: entries(value.images, 12), videos: entries(value.videos, 3) };
}

export async function readOwnerMedia(
  householdId: string,
  kind: MediaKind,
  index: number,
  signal?: AbortSignal,
): Promise<Blob | null> {
  const response = await mediaRequest(householdId, { kind, index }, signal);
  if (!response) return null;
  const mime = response.headers.get("content-type")?.split(";")[0]?.trim();
  const supported =
    kind === "video" ? ["video/mp4", "video/webm"] : ["image/png", "image/jpeg", "image/webp"];
  if (!mime || !supported.includes(mime)) return null;
  return response.blob();
}
