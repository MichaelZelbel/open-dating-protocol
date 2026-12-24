import type { PictureKind } from "@/lib/cherishly/api";
import type { GalleryImage } from "./gallery";

/**
 * Choosing the main picture from the gallery, as a pure change of the editor's draft.
 *
 * The saved record keeps its shape: images[0] is the main picture. The editor holds the draft as
 * saved pictures (in order), new pictures not yet uploaded, and the main-picture choice, so the
 * swap is written back in a form the existing save already understands:
 *   - a saved picture becomes main: it moves to the front of the saved list;
 *   - a new picture becomes main: it moves to the front of the new pictures and the draft says
 *     `promote`, so the save puts it before every saved picture.
 * The picture that was main goes into the gallery and keeps the kind shown at the moment of the swap.
 */

/** The kind a new, not yet uploaded picture will be saved with. */
const newPictureKinds = new WeakMap<Blob, PictureKind>();
export const kindOfNewPicture = (file: Blob): PictureKind => newPictureKinds.get(file) ?? "photo";
export const setKindOfNewPicture = (file: Blob, kind: PictureKind): void => {
  newPictureKinds.set(file, kind);
};

export type DraftPicture = {
  blob: Blob | null;
  url: string;
  kind: PictureKind;
  remove: boolean;
  /** the first new picture is the main one, ahead of every saved picture */
  promote?: boolean;
};

export type PictureDraftState<P extends DraftPicture = DraftPicture> = {
  pic: P;
  saved: GalleryImage[];
  extras: File[];
};

export type MainTarget = { from: "saved"; item: GalleryImage } | { from: "new"; file: File };

export const toRecordKind = (kind: PictureKind): string => kind.replaceAll("_", "-");
export const fromRecordKind = (kind: unknown): PictureKind =>
  kind === "avatar" ? "avatar" : kind === "game-character" ? "game_character" : "photo";

/** True when the first new picture is the main picture: it was promoted, or nothing saved is left to lead. */
export function leadsFromNew(d: PictureDraftState): boolean {
  if (d.pic.blob || !d.extras.length) return false;
  if (d.pic.promote) return true;
  return d.pic.remove ? d.saved.length <= 1 : d.saved.length === 0;
}

/** Make `target` the main picture; the former main picture moves into the gallery. */
export function makeMainPicture<P extends DraftPicture>(
  d: PictureDraftState<P>,
  target: MainTarget,
): PictureDraftState<P> {
  const { pic } = d;
  // What is main now, and which saved pictures remain once a picture that was going to be
  // replaced or removed is out of the way.
  let saved = d.saved;
  let extras = d.extras;
  let former: { from: "saved"; item: GalleryImage } | { from: "new"; file: File } | null = null;
  if (pic.blob) {
    const file = new File([pic.blob], "main.webp", { type: pic.blob.type || "image/webp" });
    former = { from: "new", file };
    saved = saved.slice(1);
  } else if (leadsFromNew(d)) {
    former = { from: "new", file: extras[0]! };
    extras = extras.slice(1);
    saved = pic.remove ? saved.slice(1) : saved;
  } else {
    if (pic.remove) saved = saved.slice(1);
    const head = saved[0];
    if (head) former = { from: "saved", item: head };
    saved = saved.slice(1);
  }
  if (target.from === "saved" ? !saved.includes(target.item) : !extras.includes(target.file))
    return d;

  if (former?.from === "new") setKindOfNewPicture(former.file, pic.kind);
  const demoted: GalleryImage | null =
    former?.from === "saved"
      ? { ...former.item, record: { ...former.item.record, kind: toRecordKind(pic.kind) } }
      : null;

  if (target.from === "saved") {
    const rest = saved.filter((item) => item !== target.item);
    return {
      pic: {
        ...pic,
        blob: null,
        url: target.item.url,
        kind: fromRecordKind(target.item.record["kind"]),
        remove: false,
        promote: false,
      },
      saved: [target.item, ...(demoted ? [demoted] : []), ...rest],
      extras: former?.from === "new" ? [former.file, ...extras] : extras,
    };
  }
  const rest = extras.filter((file) => file !== target.file);
  const nextSaved = [...(demoted ? [demoted] : []), ...saved];
  return {
    pic: {
      ...pic,
      blob: null,
      url: "",
      kind: kindOfNewPicture(target.file),
      remove: false,
      promote: nextSaved.length > 0,
    },
    saved: nextSaved,
    extras: [target.file, ...(former?.from === "new" ? [former.file] : []), ...rest],
  };
}
