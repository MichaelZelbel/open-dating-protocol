import { type ReactNode, useEffect, useState } from "react";
import {
  type MediaEntry,
  type MediaState,
  readOwnerGallery,
  readOwnerMedia,
} from "@/lib/open-dating/owner-media";

type Asset = MediaEntry & { url: string; poster?: string };

const CHECKING = "Being checked. Others will see it once the check has passed it.";
const SHOWN = "Checked. Others see it with your profile.";
const KEPT_OFF = "The check did not pass this, so others do not see it.";

// The server tells only the owner what the check is doing with each picture and video; a fixed
// sentence (notShown) without a state comes from a server that predates the states, and means the
// same as "kept off".
const stateOf = (item: MediaEntry): MediaState | undefined =>
  item.state ?? (item.notShown ? "kept_off" : undefined);

// Every picture and video is shown to its owner, with one short line on where the check stands:
// being checked, passed, or not passed (then with the server's fixed sentence saying why).
function Marked({ item, children }: { item: Asset; children: ReactNode }) {
  const state = stateOf(item);
  if (!state) return <>{children}</>;
  return (
    <figure className="pl-media-figure">
      {children}
      <figcaption className="pl-meta">
        {state === "kept_off" ? (
          <>
            <strong>{KEPT_OFF}</strong>
            {item.notShown ? ` ${item.notShown}` : null}
          </>
        ) : state === "checking" ? (
          CHECKING
        ) : (
          SHOWN
        )}
      </figcaption>
    </figure>
  );
}

// The main picture is already in the portrait at the top, so its line stands alone; a passed main
// picture needs none.
function mainNoteOf(main: MediaEntry | undefined): string {
  const state = main ? stateOf(main) : undefined;
  if (state === "checking")
    return "Your main picture is being checked. Others will see it once the check has passed it.";
  if (state === "kept_off")
    return [
      "The check did not pass your main picture, so others do not see it.",
      main?.notShown ?? "",
    ]
      .join(" ")
      .trim();
  return "";
}

// `mainShown`: the portrait at the top of the page already shows the main picture, so the gallery
// leaves it out. The server serves every picture to its owner, so the owner's portrait shows the
// main picture even when it is kept off the profile for others: then the gallery says so in one
// line instead of showing the picture again.
export function OwnerSpaceMedia({
  householdId,
  mainShown = false,
}: {
  householdId: string;
  mainShown?: boolean;
}) {
  const [gallery, setGallery] = useState<{
    images: Asset[];
    videos: Asset[];
    mainNote: string;
  } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const urls: string[] = [];
    const { signal } = controller;
    setGallery(null);
    setError("");

    async function asset(kind: "image" | "video" | "poster", index: number): Promise<string> {
      const blob = await readOwnerMedia(householdId, kind, index, signal).catch(() => null);
      if (!blob || signal.aborted) return "";
      const url = URL.createObjectURL(blob);
      urls.push(url);
      return url;
    }

    async function load() {
      const manifest = await readOwnerGallery(householdId, signal);
      if (!manifest || signal.aborted) return;
      const pictures = manifest.images.filter((_, position) => !(mainShown && position === 0));
      const mainNote = mainShown ? mainNoteOf(manifest.images[0]) : "";
      const [images, videos] = await Promise.all([
        Promise.all(
          pictures.map(async (item) => ({ ...item, url: await asset("image", item.index) })),
        ),
        Promise.all(
          manifest.videos.map(async (item) => {
            const [url, poster] = await Promise.all([
              asset("video", item.index),
              asset("poster", item.index),
            ]);
            return { ...item, url, poster };
          }),
        ),
      ]);
      if (!signal.aborted) setGallery({ images, videos, mainNote });
    }

    void load().catch(() => {
      if (!signal.aborted) setError("This gallery could not be loaded. Try again in a moment.");
    });
    return () => {
      controller.abort();
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [householdId, mainShown]);

  const images = gallery?.images.filter((item) => item.url) ?? [];
  const videos = gallery?.videos.filter((item) => item.url) ?? [];
  const missing =
    (gallery?.images.length ?? 0) + (gallery?.videos.length ?? 0) - images.length - videos.length;
  const mainNote = gallery?.mainNote ?? "";
  if (!error && !images.length && !videos.length && !missing && !mainNote) return null;
  return (
    <section className="pl-section" aria-label="Profile media">
      <h2>Gallery</h2>
      {error ? (
        <p role="alert" className="pl-error">
          {error}
        </p>
      ) : null}
      {mainNote ? <p className="pl-meta">{mainNote}</p> : null}
      {missing > 0 ? (
        <p className="pl-meta">
          {images.length || videos.length
            ? "Some of this gallery is unavailable right now."
            : "This gallery is unavailable right now."}
        </p>
      ) : null}
      {images.length > 0 ? (
        <div className="pl-media-grid">
          {images.map((item) => (
            <Marked key={item.index} item={item}>
              <img
                src={item.url}
                className="pl-media-item"
                width={400}
                height={400}
                alt={item.alt}
                decoding="async"
              />
            </Marked>
          ))}
        </div>
      ) : null}
      {videos.length > 0 ? (
        <div className="pl-media-grid">
          {videos.map((item) => (
            <Marked key={item.index} item={item}>
              <video
                src={item.url}
                poster={item.poster}
                className="pl-media-item"
                controls
                playsInline
                preload="metadata"
                aria-label={item.alt}
              />
            </Marked>
          ))}
        </div>
      ) : null}
    </section>
  );
}
