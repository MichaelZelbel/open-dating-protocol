import { beforeEach, describe, expect, it, vi } from "vitest";
import { readGallery, saveGallery, videoDurationMs } from "./gallery";
import { restoreSpace } from "./auth";
import { setKindOfNewPicture } from "./main-picture";

vi.mock("./auth", () => ({ restoreSpace: vi.fn(), requireOwnerSpace: vi.fn() }));
vi.mock("@/lib/cherishly/api", () => ({
  squareOrFail: vi.fn(async () => ({ ok: true, blob: new Blob(["image"], { type: "image/webp" }) })),
}));

describe("reading the gallery", () => {
  const account = (getProfile: () => Promise<unknown>) =>
    vi.mocked(restoreSpace).mockResolvedValue({
      did: "did:plc:abcdefghijklmnopqrstuvwx",
      space: { getProfile },
    } as unknown as Awaited<ReturnType<typeof restoreSpace>>);

  it("is empty for an account without a profile, so the next save can write one", async () => {
    account(async () => null);
    expect(await readGallery()).toEqual({
      snapshot: { images: [], videos: [] }, images: [], videos: [],
    });
  });

  it("is never taken for empty when the account did not answer", async () => {
    account(async () => { throw new Error("no answer"); });
    await expect(readGallery()).rejects.toThrow("no answer");
    vi.mocked(restoreSpace).mockResolvedValue(null);
    await expect(readGallery()).rejects.toThrow("unavailable right now");
  });
});

describe("wizard gallery save", () => {
  const putRawRecord = vi.fn();
  const uploadBlob = vi.fn();
  beforeEach(() => {
    putRawRecord.mockReset();
    uploadBlob.mockReset().mockImplementation(async (blob: Blob) => ({
      $type: "blob", ref: { $link: `cid-${blob.type}-${uploadBlob.mock.calls.length}` },
      mimeType: blob.type, size: blob.size,
    }));
    vi.mocked(restoreSpace).mockResolvedValue({
      did: "did:plc:abcdefghijklmnopqrstuvwx",
      space: {
        getProfile: async () => ({ $type: "com.opendatingprotocol.profile", images: [{ image: { ref: { $link: "lead" } }, kind: "avatar" }] }),
        uploadBlob, putRawRecord,
      },
    } as unknown as Awaited<ReturnType<typeof restoreSpace>>);
  });

  it("adds multiple pictures and a short video with its own frame as poster", async () => {
    const originalCreate = document.createElement.bind(document);
    const create = vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      if (tag === "canvas") return {
        width: 0, height: 0,
        getContext: () => ({ drawImage: () => {} }),
        toBlob: (done: (blob: Blob) => void) => done(new Blob(["frame"], { type: "image/webp" })),
      } as unknown as HTMLCanvasElement;
      if (tag !== "video") return originalCreate(tag);
      const video = { duration: 8, videoWidth: 640, videoHeight: 360,
        onloadedmetadata: null as (() => void) | null, onseeked: null as (() => void) | null };
      Object.defineProperty(video, "src", { set: () => queueMicrotask(() => video.onloadedmetadata?.()) });
      Object.defineProperty(video, "currentTime", { set: () => queueMicrotask(() => video.onseeked?.()) });
      return video as unknown as HTMLVideoElement;
    }) as typeof document.createElement);
    const objectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    try {
      const images = [new File(["one"], "one.png", { type: "image/png" }), new File(["two"], "two.png", { type: "image/png" })];
      const videos = [new File(["clip"], "hello.mp4", { type: "video/mp4" })];
      await saveGallery({ lead: { blob: null, remove: false, kind: "avatar" }, newImages: images, newVideos: videos });
      const saved = putRawRecord.mock.calls[0]?.[2] as Record<string, unknown>;
      const gallery = saved["images"] as { image: { ref: { $link: string } } }[];
      const clips = saved["videos"] as { poster: { ref: { $link: string } }; durationMs: number }[];
      expect(gallery).toHaveLength(3);
      expect(gallery[0]?.image.ref.$link).toBe("lead");
      expect(clips).toHaveLength(1);
      expect(clips[0]?.poster.ref.$link).toContain("image/webp");
      expect(clips[0]?.poster.ref.$link).not.toBe(gallery[0]?.image.ref.$link);
      expect(clips[0]?.durationMs).toBe(8000);
    } finally { create.mockRestore(); objectUrl.mockRestore(); revoke.mockRestore(); }
  });

  it("rejects a clip larger than the current host permits before upload", async () => {
    const big = new File([new Uint8Array(16 * 1024 * 1024 + 1)], "too-big.mp4", { type: "video/mp4" });
    await expect(videoDurationMs(big)).rejects.toThrow("under 16 MB");
    expect(uploadBlob).not.toHaveBeenCalled();
  });

  it("refuses a full gallery before uploading any files", async () => {
    vi.mocked(restoreSpace).mockResolvedValue({
      did: "did:plc:abcdefghijklmnopqrstuvwx",
      space: { getProfile: async () => ({ images: Array.from({ length: 12 }, () => ({ image: {} })), videos: [] }) },
    } as unknown as Awaited<ReturnType<typeof restoreSpace>>);
    await expect(saveGallery({ lead: { blob: null, remove: false, kind: "photo" },
      newImages: [new File(["image"], "new.png", { type: "image/png" })], newVideos: [] }))
      .rejects.toThrow("gallery is full");
    expect(putRawRecord).not.toHaveBeenCalled();
  });

  it("saves an added photo with the existing lead and video in one profile write", async () => {
    const lead = { image: { ref: { $link: "lead" } }, kind: "avatar" };
    const clip = { video: { ref: { $link: "video" } }, poster: { ref: { $link: "poster" } }, durationMs: 8000 };
    const current = { $type: "com.opendatingprotocol.profile", displayName: "Existing", images: [lead], videos: [clip], picture: lead.image, pictureKind: "avatar" };
    vi.mocked(restoreSpace).mockResolvedValue({
      did: "did:plc:abcdefghijklmnopqrstuvwx",
      space: { getProfile: async () => current, uploadBlob, putRawRecord },
    } as unknown as Awaited<ReturnType<typeof restoreSpace>>);
    await saveGallery({
      original: { images: [lead], videos: [clip] },
      images: [{ record: lead, url: "blob:lead" }],
      videos: [{ record: clip, poster: "blob:poster" }],
      lead: { blob: null, remove: false, kind: "avatar" },
      newImages: [new File(["photo"], "new.png", { type: "image/png" })],
      newVideos: [],
    });
    expect(uploadBlob).toHaveBeenCalledTimes(1);
    expect(putRawRecord).toHaveBeenCalledTimes(1);
    const saved = putRawRecord.mock.calls[0]?.[2] as typeof current;
    expect(saved.images).toHaveLength(2);
    expect(saved.images[0]).toEqual(lead);
    expect(saved.videos).toEqual([clip]);
    expect(saved.picture).toEqual(lead.image);
  });

  it("keeps the gallery unchanged when an image upload fails", async () => {
    const lead = { image: { ref: { $link: "lead" } }, kind: "photo" };
    vi.mocked(restoreSpace).mockResolvedValue({
      did: "did:plc:abcdefghijklmnopqrstuvwx",
      space: { getProfile: async () => ({ $type: "com.opendatingprotocol.profile", images: [lead] }),
        uploadBlob: vi.fn().mockRejectedValue(new Error("Upload refused")), putRawRecord },
    } as unknown as Awaited<ReturnType<typeof restoreSpace>>);
    await expect(saveGallery({
      original: { images: [lead], videos: [] }, images: [{ record: lead, url: "blob:lead" }], videos: [],
      lead: { blob: null, remove: false, kind: "photo" },
      newImages: [new File(["photo"], "new.png", { type: "image/png" })], newVideos: [],
    })).rejects.toThrow("Upload refused");
    expect(putRawRecord).not.toHaveBeenCalled();
  });

  it("promotes the next saved picture and removes a video in the same write", async () => {
    const first = { image: { ref: { $link: "first" } }, kind: "photo" };
    const second = { image: { ref: { $link: "second" } }, kind: "avatar" };
    const clip = { video: { ref: { $link: "clip" } }, poster: { ref: { $link: "cover" } }, durationMs: 1000 };
    vi.mocked(restoreSpace).mockResolvedValue({
      did: "did:plc:abcdefghijklmnopqrstuvwx",
      space: { getProfile: async () => ({ $type: "com.opendatingprotocol.profile", images: [first, second], videos: [clip], picture: first.image }),
        uploadBlob, putRawRecord },
    } as unknown as Awaited<ReturnType<typeof restoreSpace>>);
    await saveGallery({ original: { images: [first, second], videos: [clip] },
      images: [{ record: first, url: "blob:first" }, { record: second, url: "blob:second" }], videos: [],
      lead: { blob: null, remove: true, kind: "avatar" }, newImages: [], newVideos: [] });
    expect(uploadBlob).not.toHaveBeenCalled();
    expect(putRawRecord).toHaveBeenCalledTimes(1);
    const saved = putRawRecord.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(saved["images"]).toEqual([second]);
    expect(saved["picture"]).toEqual(second.image);
    expect(saved["videos"]).toBeUndefined();
  });

  it("puts a chosen new picture first, keeps the former main picture and its kind, and loses nothing", async () => {
    const first = { image: { ref: { $link: "first" } }, kind: "avatar" };
    const second = { image: { ref: { $link: "second" } }, kind: "photo" };
    vi.mocked(restoreSpace).mockResolvedValue({
      did: "did:plc:abcdefghijklmnopqrstuvwx",
      space: { getProfile: async () => ({ $type: "com.opendatingprotocol.profile", images: [first, second], picture: first.image }),
        uploadBlob, putRawRecord },
    } as unknown as Awaited<ReturnType<typeof restoreSpace>>);
    const chosen = new File(["chosen"], "chosen.webp", { type: "image/webp" });
    const other = new File(["other"], "other.webp", { type: "image/webp" });
    setKindOfNewPicture(chosen, "game_character");
    await saveGallery({
      original: { images: [first, second], videos: [] },
      images: [{ record: first, url: "blob:first" }, { record: second, url: "blob:second" }], videos: [],
      lead: { blob: null, remove: false, kind: "game_character", promote: true },
      newImages: [chosen, other], newVideos: [],
    });
    const saved = putRawRecord.mock.calls[0]?.[2] as { images: { image: { ref: { $link: string } }; kind: string }[]; picture: unknown; pictureKind: string };
    expect(saved.images).toHaveLength(4);
    expect(saved.images[0]?.kind).toBe("game-character");
    expect(saved.images[0]?.image.ref.$link).toContain("image/webp");
    expect(saved.picture).toEqual(saved.images[0]?.image);
    expect(saved.pictureKind).toBe("game-character");
    expect(saved.images.slice(1, 3)).toEqual([first, second]);
  });

  it("adds nothing twice when the answer to the first save got lost and save is pressed again", async () => {
    // a home names a file after what is in it: the same file has the same name
    uploadBlob.mockImplementation(async (blob: Blob) => ({ $type: "blob", ref: { $link: `cid-${blob.size}` }, mimeType: blob.type, size: blob.size }));
    const { squareOrFail } = await import("@/lib/cherishly/api");
    vi.mocked(squareOrFail).mockImplementation(async (file) => ({ ok: true, blob: file }));
    let record: Record<string, unknown> = { $type: "com.opendatingprotocol.profile" };
    vi.mocked(restoreSpace).mockResolvedValue({
      did: "did:plc:abcdefghijklmnopqrstuvwx",
      space: { getProfile: async () => record, uploadBlob, putRawRecord },
    } as unknown as Awaited<ReturnType<typeof restoreSpace>>);
    putRawRecord.mockImplementation(async (_did: string, _collection: string, next: Record<string, unknown>) => { record = next; });
    const save = () => saveGallery({
      lead: { blob: new Blob(["lead"]), remove: false, kind: "avatar" },
      newImages: [new File(["second"], "2.png"), new File(["the third"], "3.png")], newVideos: [],
    });
    await save();
    const once = structuredClone(record);
    await save();
    expect((once["images"] as unknown[])).toHaveLength(3);
    expect(record).toEqual(once);
    vi.mocked(squareOrFail).mockImplementation(async () => ({ ok: true, blob: new Blob(["image"], { type: "image/webp" }) }));
  });

  it("writes a saved picture chosen from the gallery first, with the old main picture behind it", async () => {
    const first = { image: { ref: { $link: "first" } }, kind: "photo" };
    const second = { image: { ref: { $link: "second" } }, kind: "avatar" };
    vi.mocked(restoreSpace).mockResolvedValue({
      did: "did:plc:abcdefghijklmnopqrstuvwx",
      space: { getProfile: async () => ({ $type: "com.opendatingprotocol.profile", images: [first, second], picture: first.image }),
        uploadBlob, putRawRecord },
    } as unknown as Awaited<ReturnType<typeof restoreSpace>>);
    await saveGallery({
      original: { images: [first, second], videos: [] },
      images: [{ record: second, url: "blob:second" }, { record: first, url: "blob:first" }], videos: [],
      lead: { blob: null, remove: false, kind: "avatar" }, newImages: [], newVideos: [],
    });
    const saved = putRawRecord.mock.calls[0]?.[2] as { images: unknown[]; picture: unknown; pictureKind: string };
    expect(saved.images).toEqual([second, first]);
    expect(saved.picture).toEqual(second.image);
    expect(saved.pictureKind).toBe("avatar");
  });
});
