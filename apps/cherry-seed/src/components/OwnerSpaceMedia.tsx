import { useEffect, useState } from "react";
import { readOwnerGallery, readOwnerMedia } from "@/lib/open-dating/owner-media";

type Asset = { index: number; alt: string; url: string; poster?: string };

export function OwnerSpaceMedia({ householdId }: { householdId: string }) {
  const [gallery, setGallery] = useState<{ images: Asset[]; videos: Asset[] } | null>(null);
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
      const [images, videos] = await Promise.all([
        Promise.all(manifest.images.map(async (item) => ({ ...item, url: await asset("image", item.index) }))),
        Promise.all(manifest.videos.map(async (item) => {
          const [url, poster] = await Promise.all([asset("video", item.index), asset("poster", item.index)]);
          return { ...item, url, poster };
        })),
      ]);
      if (!signal.aborted) setGallery({ images, videos });
    }

    void load().catch(() => {
      if (!signal.aborted) setError("This gallery could not be loaded. Try again in a moment.");
    });
    return () => {
      controller.abort();
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [householdId]);

  const images = gallery?.images.filter((item) => item.url) ?? [];
  const videos = gallery?.videos.filter((item) => item.url) ?? [];
  const missing = (gallery?.images.length ?? 0) + (gallery?.videos.length ?? 0) - images.length - videos.length;
  if (!error && !images.length && !videos.length && !missing) return null;
  return (
    <section className="pl-section" aria-label="Profile media">
      <h2>Gallery</h2>
      {error ? <p role="alert" className="pl-error">{error}</p> : null}
      {missing > 0 ? <p className="pl-meta">{images.length || videos.length ? "Some of this gallery is unavailable right now." : "This gallery is unavailable right now."}</p> : null}
      {images.length > 0 ? <div className="pl-media-grid">
        {images.map((item) => (
          <img key={item.index} src={item.url} className="pl-media-item" width={400} height={400} alt={item.alt} decoding="async" />
        ))}
      </div> : null}
      {videos.length > 0 ? <div className="pl-media-grid">
        {videos.map((item) => (
          <video key={item.index} src={item.url} poster={item.poster} className="pl-media-item" controls playsInline preload="metadata" aria-label={item.alt} />
        ))}
      </div> : null}
    </section>
  );
}
