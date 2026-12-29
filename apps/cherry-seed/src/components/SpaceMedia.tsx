import { useEffect, useRef, useState } from "react";
import { restoreSpace } from "@/lib/open-dating/auth";
import { squareOrFail } from "@/lib/cherishly/api";
import { videoDurationMs, videoPoster } from "@/lib/open-dating/gallery";
import { accountShut } from "@/lib/open-dating/own-account";
import { memberMessage } from "@/lib/member-error";
import type { RecordValue } from "@/lib/open-dating/space";

type ImageItem = RecordValue & { image: RecordValue; kind?: string; alt?: string };
type VideoItem = RecordValue & {
  video: RecordValue;
  poster: RecordValue;
  durationMs: number;
  alt?: string;
};
type Display = { url: string; alt: string; poster?: string };

const cidOf = (blob: RecordValue | undefined): string | null => {
  const ref = blob?.["ref"] as RecordValue | undefined;
  return typeof ref?.["$link"] === "string" ? ref["$link"] : null;
};

function move<T>(items: T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
}

// `mainShown`: the portrait at the top of the page already shows the first picture, so the
// read-only gallery leaves it out.
export function SpaceMedia({
  did,
  editable = false,
  mainShown = false,
}: {
  did: string;
  editable?: boolean;
  mainShown?: boolean;
}) {
  const [images, setImages] = useState<ImageItem[]>([]);
  const [videos, setVideos] = useState<VideoItem[]>([]);
  const [imageViews, setImageViews] = useState<Display[]>([]);
  const [videoViews, setVideoViews] = useState<Display[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mediaUrls = useRef<string[]>([]);

  const refresh = async () => {
    const connection = await restoreSpace();
    if (!connection) throw new Error(accountShut("Your gallery is unavailable right now."));
    const record = editable
      ? await connection.space.getProfile(did)
      : await (await connection.reader()).getRecord(did, "com.opendatingprotocol.profile");
    if (!record) {
      setImages([]);
      setVideos([]);
      return;
    }
    const imageItems = Array.isArray(record["images"]) ? (record["images"] as ImageItem[]) : [];
    const videoItems = Array.isArray(record["videos"]) ? (record["videos"] as VideoItem[]) : [];
    const reader = editable ? null : await connection.reader();
    const blob = async (cid: string) =>
      reader ? reader.getBlob(did, cid) : connection.space.getBlob(did, cid);
    const leftOut = mainShown && !editable ? 1 : 0;
    const imageUrls = await Promise.all(
      imageItems.slice(leftOut).map(async (item) => {
        const cid = cidOf(item.image);
        let url = "";
        if (cid)
          try {
            url = URL.createObjectURL(await blob(cid));
          } catch {
            /* Other media still loads. */
          }
        return { url, alt: item.alt ?? "Profile picture" };
      }),
    );
    const videoUrls = await Promise.all(
      videoItems.map(async (item) => {
        const cid = cidOf(item.video);
        const posterCid = cidOf(item.poster);
        let url = "";
        let poster = "";
        if (cid)
          try {
            url = URL.createObjectURL(await blob(cid));
          } catch {
            /* Other media still loads. */
          }
        if (posterCid)
          try {
            poster = URL.createObjectURL(await blob(posterCid));
          } catch {
            /* Video still loads. */
          }
        return { url, poster, alt: item.alt ?? "Profile video" };
      }),
    );
    mediaUrls.current.forEach((url) => URL.revokeObjectURL(url));
    mediaUrls.current = [
      ...imageUrls.map((item) => item.url),
      ...videoUrls.flatMap((item) => [item.url, item.poster]),
    ].filter(Boolean);
    setImageViews(imageUrls);
    setVideoViews(videoUrls);
    setImages(imageItems.slice(leftOut));
    setVideos(videoItems);
  };

  useEffect(() => {
    void refresh().catch((e: unknown) =>
      setError(memberMessage(e, "Your pictures and videos could not be shown. Try again.")),
    );
    return () => {
      mediaUrls.current.forEach((url) => URL.revokeObjectURL(url));
      mediaUrls.current = [];
    };
    // Media is loaded again after each save; the component owns its object URLs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [did]);

  const save = async (nextImages: ImageItem[], nextVideos: VideoItem[]) => {
    setBusy(true);
    setError("");
    try {
      const connection = await restoreSpace();
      if (!connection || connection.did !== did)
        throw new Error(accountShut("Your gallery is unavailable right now."));
      const current = await connection.space.getProfile(did);
      if (!current) throw new Error("Save your profile before adding media");
      if (
        JSON.stringify(current["images"] ?? []) !== JSON.stringify(images) ||
        JSON.stringify(current["videos"] ?? []) !== JSON.stringify(videos)
      ) {
        await refresh();
        throw new Error(
          "Your pictures or videos changed in another client. Review the latest gallery and try again.",
        );
      }
      const next: RecordValue = { ...current };
      if (nextImages.length) {
        next["images"] = nextImages;
        next["picture"] = nextImages[0]!.image;
        next["pictureKind"] = nextImages[0]!.kind ?? "photo";
      } else {
        delete next["images"];
        delete next["picture"];
        delete next["pictureKind"];
      }
      if (nextVideos.length) next["videos"] = nextVideos;
      else delete next["videos"];
      await connection.space.putRawRecord(did, "com.opendatingprotocol.profile", next);
      await refresh();
    } catch (e) {
      setError(memberMessage(e, "Your pictures and videos could not be saved. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const addImages = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setError("");
    try {
      const connection = await restoreSpace();
      if (!connection || connection.did !== did)
        throw new Error(accountShut("Your gallery is unavailable right now."));
      if (images.length + files.length > 12) throw new Error("Choose at most 12 profile pictures");
      const added: ImageItem[] = [];
      for (const file of Array.from(files)) {
        const square = await squareOrFail(file);
        if (!square.ok) throw new Error(square.error);
        const image = await connection.space.uploadBlob(square.blob);
        added.push({ image, kind: "photo", alt: "Profile picture" });
      }
      await save([...images, ...added], videos);
    } catch (e) {
      setError(memberMessage(e, "Your pictures could not be added. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const addVideo = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const connection = await restoreSpace();
      if (!connection || connection.did !== did)
        throw new Error(accountShut("Your gallery is unavailable right now."));
      if (!images[0]) throw new Error("Add a picture first");
      if (videos.length >= 3) throw new Error("Choose at most three profile videos");
      const length = await videoDurationMs(file);
      const poster = await connection.space.uploadBlob(await videoPoster(file));
      const video = await connection.space.uploadBlob(file);
      await save(images, [...videos, { video, poster, durationMs: length, alt: "Profile video" }]);
    } catch (e) {
      setError(memberMessage(e, "Your video could not be added. Try again."));
    } finally {
      setBusy(false);
    }
  };

  // Nothing left to show once the main picture is left out: no empty heading.
  if (!editable && mainShown && !error && !imageViews.length && !videoViews.length) return null;
  return (
    <section className="pl-section" aria-label="Profile media">
      <h2>Gallery</h2>
      {error ? (
        <p role="alert" className="pl-error">
          {error}
        </p>
      ) : null}
      <div className="pl-board">
        {imageViews.map((item, index) => (
          <div key={`image-${index}`}>
            {item.url ? <img src={item.url} width={240} height={240} alt={item.alt} /> : null}
            {editable ? (
              <div className="pl-row">
                <button
                  type="button"
                  disabled={busy || index === 0}
                  onClick={() => void save(move(images, index, index - 1), videos)}
                >
                  Earlier
                </button>
                <button
                  type="button"
                  disabled={busy || index === images.length - 1}
                  onClick={() => void save(move(images, index, index + 1), videos)}
                >
                  Later
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void save(
                      images.filter((_, i) => i !== index),
                      videos,
                    )
                  }
                >
                  Remove
                </button>
              </div>
            ) : null}
          </div>
        ))}
      </div>
      <div className="pl-board">
        {videoViews.map((item, index) => (
          <div key={`video-${index}`}>
            {item.url ? (
              <video
                src={item.url}
                poster={item.poster}
                controls
                preload="metadata"
                aria-label={item.alt}
                width={320}
              />
            ) : null}
            {editable ? (
              <div className="pl-row">
                <button
                  type="button"
                  disabled={busy || index === 0}
                  onClick={() => void save(images, move(videos, index, index - 1))}
                >
                  Earlier
                </button>
                <button
                  type="button"
                  disabled={busy || index === videos.length - 1}
                  onClick={() => void save(images, move(videos, index, index + 1))}
                >
                  Later
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void save(
                      images,
                      videos.filter((_, i) => i !== index),
                    )
                  }
                >
                  Remove
                </button>
              </div>
            ) : null}
          </div>
        ))}
      </div>
      {editable ? (
        <div className="pl-row">
          <label className="pl-btn pl-btn-ghost pl-file">
            Add pictures
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              disabled={busy || images.length >= 12}
              onChange={(e) => {
                void addImages(e.target.files);
                e.target.value = "";
              }}
            />
          </label>
          <label className="pl-btn pl-btn-ghost pl-file">
            Add a short video
            <input
              type="file"
              accept="video/mp4,video/webm"
              disabled={busy || videos.length >= 3}
              onChange={(e) => {
                void addVideo(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      ) : null}
    </section>
  );
}
