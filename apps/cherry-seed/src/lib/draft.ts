// The "Turn on a listing" wizard keeps its draft in local storage (essential: it survives a reload
// and the trip through the confirmation email). Shared with the confirm page, which offers to
// finish a listing that is waiting.
export const DRAFT_KEY = "cherishly-listing-draft";

export function hasDraft(): boolean {
  try {
    return Boolean(window.localStorage.getItem(DRAFT_KEY));
  } catch {
    return false;
  }
}

// The picture chosen while creating a profile, made square already, kept as a data URL so it
// survives the trip through the confirmation email too. Gone once the profile is created.
export const PICTURE_DRAFT_KEY = "cherishly-picture-draft";

export type StoredPicture = { url: string; kind: "photo" | "avatar" | "game_character" };

export function readPictureDraft(): StoredPicture | null {
  try {
    const raw = window.localStorage.getItem(PICTURE_DRAFT_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<StoredPicture>;
    if (typeof v.url !== "string" || !v.url.startsWith("data:image/")) return null;
    const kind = v.kind === "avatar" || v.kind === "game_character" ? v.kind : "photo";
    return { url: v.url, kind };
  } catch {
    return null;
  }
}

export function writePictureDraft(p: StoredPicture | null) {
  try {
    if (p) window.localStorage.setItem(PICTURE_DRAFT_KEY, JSON.stringify(p));
    else window.localStorage.removeItem(PICTURE_DRAFT_KEY);
  } catch {
    // storage blocked or full: the picture stays in this page only
  }
}
