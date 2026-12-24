import { describe, expect, it } from "vitest";
import type { GalleryImage } from "./gallery";
import {
  kindOfNewPicture,
  leadsFromNew,
  makeMainPicture,
  setKindOfNewPicture,
  type DraftPicture,
} from "./main-picture";

const saved = (name: string, kind = "photo"): GalleryImage => ({
  record: { image: { ref: { $link: name } }, kind },
  url: `blob:${name}`,
});
const file = (name: string) => new File([name], `${name}.webp`, { type: "image/webp" });
const pic = (extra: Partial<DraftPicture> = {}): DraftPicture => ({
  blob: null,
  url: "blob:a",
  kind: "photo",
  remove: false,
  ...extra,
});
const link = (item: GalleryImage) => (item.record["image"] as { ref: { $link: string } }).ref.$link;

describe("making a gallery picture the main picture", () => {
  it("moves a saved picture to the front and the former main picture behind it, with its kind", () => {
    const [a, b, c] = [saved("a", "photo"), saved("b", "avatar"), saved("c")];
    const next = makeMainPicture(
      { pic: pic({ kind: "game_character" }), saved: [a!, b!, c!], extras: [] },
      { from: "saved", item: b! },
    );
    expect(next.saved.map(link)).toEqual(["b", "a", "c"]);
    expect(next.pic.url).toBe("blob:b");
    expect(next.pic.kind).toBe("avatar");
    // the former main picture keeps the kind that was showing for it
    expect(next.saved[1]?.record["kind"]).toBe("game-character");
    expect(next.pic.remove).toBe(false);
  });

  it("does not lose or repeat a picture", () => {
    const list = [saved("a"), saved("b"), saved("c"), saved("d")];
    const next = makeMainPicture(
      { pic: pic(), saved: list, extras: [file("x")] },
      { from: "saved", item: list[3]! },
    );
    expect(next.saved.map(link).sort()).toEqual(["a", "b", "c", "d"]);
    expect(next.extras).toHaveLength(1);
  });

  it("keeps the picture that is waiting to be removed where it is, out of the gallery", () => {
    const [a, b, c] = [saved("a"), saved("b"), saved("c", "avatar")];
    const next = makeMainPicture(
      { pic: pic({ remove: true, url: "" }), saved: [a!, b!, c!], extras: [] },
      { from: "saved", item: c! },
    );
    // a was being removed: it is no longer in the list, c leads, b follows
    expect(next.saved.map(link)).toEqual(["c", "b"]);
    expect(next.pic.remove).toBe(false);
  });

  it("puts an unsaved new main picture into the gallery and drops only the saved one it replaced", () => {
    const [a, b] = [saved("a"), saved("b", "avatar")];
    const blob = new Blob(["new"], { type: "image/webp" });
    const next = makeMainPicture(
      { pic: pic({ blob, url: "data:new", kind: "avatar" }), saved: [a!, b!], extras: [] },
      { from: "saved", item: b! },
    );
    expect(next.pic.blob).toBeNull();
    expect(next.saved.map(link)).toEqual(["b"]);
    expect(next.extras).toHaveLength(1);
    expect(kindOfNewPicture(next.extras[0]!)).toBe("avatar");
  });

  it("promotes a new picture and keeps the saved main picture in the gallery", () => {
    const [a, b] = [saved("a", "avatar"), saved("b")];
    const x = file("x");
    const y = file("y");
    setKindOfNewPicture(y, "game_character");
    const next = makeMainPicture(
      { pic: pic({ kind: "avatar" }), saved: [a!, b!], extras: [x, y] },
      { from: "new", file: y },
    );
    expect(next.extras).toEqual([y, x]);
    expect(next.pic.promote).toBe(true);
    expect(next.pic.kind).toBe("game_character");
    expect(next.saved.map(link)).toEqual(["a", "b"]);
    expect(next.saved[0]?.record["kind"]).toBe("avatar");
    expect(leadsFromNew(next)).toBe(true);
  });

  it("swaps two new pictures when nothing is saved yet", () => {
    const x = file("x");
    const y = file("y");
    const next = makeMainPicture(
      { pic: pic({ url: "", kind: "avatar" }), saved: [], extras: [x, y] },
      { from: "new", file: y },
    );
    expect(next.extras).toEqual([y, x]);
    expect(next.pic.promote).toBe(false);
    expect(kindOfNewPicture(x)).toBe("avatar");
    expect(leadsFromNew(next)).toBe(true);
  });

  it("turns an unsaved main picture into a gallery picture when a new gallery picture takes over", () => {
    const blob = new Blob(["new"], { type: "image/webp" });
    const x = file("x");
    const next = makeMainPicture(
      { pic: pic({ blob, url: "data:new" }), saved: [], extras: [x] },
      { from: "new", file: x },
    );
    expect(next.pic.blob).toBeNull();
    expect(next.extras).toHaveLength(2);
    expect(next.extras[0]).toBe(x);
  });

  it("changes nothing for a picture that is not in the gallery", () => {
    const state = { pic: pic(), saved: [saved("a")], extras: [] as File[] };
    expect(makeMainPicture(state, { from: "saved", item: saved("zzz") })).toBe(state);
  });
});
