import { useState } from "react";
import type { SampleGallery } from "@/protocol/types";

// A fictional sample's pictures and short videos. They live in the sample's own Open Dating
// account; Cherishly's server reads them back out of it for every view and keeps no copy
// (src/lib/open-dating/sample-media.ts). A member's own gallery is SpaceMedia, read by their
// browser with their own account.
//
// A picture or video whose source cannot be reached right now is left out rather than shown
// broken, and if that leaves nothing the section says so.
export function SampleMedia({ media }: { media: SampleGallery }) {
  const [unreachable, setUnreachable] = useState<string[]>([]);
  const gone = (url: string) =>
    setUnreachable((list) => (list.includes(url) ? list : [...list, url]));
  const images = media.images.filter((item) => !unreachable.includes(item.url));
  const videos = media.videos.filter((item) => !unreachable.includes(item.url));
  const declared = media.images.length + media.videos.length;

  return (
    <section className="pl-section" aria-label="Profile media">
      <h2>Gallery</h2>
      {images.length === 0 && videos.length === 0 ? (
        <p className="pl-fine">
          {declared === 0
            ? "This sample has nothing in its gallery yet."
            : "This gallery could not be loaded right now. Try again later."}
        </p>
      ) : (
        <>
          {images.length ? (
            <div className="pl-media-grid">
              {images.map((item) => (
                <img
                  key={item.url}
                  src={item.url}
                  alt={`${item.alt} (fictional)`}
                  className="pl-media-item"
                  width={400}
                  height={400}
                  loading="lazy"
                  decoding="async"
                  onError={() => gone(item.url)}
                />
              ))}
            </div>
          ) : null}
          {videos.length ? (
            <div className="pl-media-grid">
              {videos.map((item) => (
                <video
                  key={item.url}
                  src={item.url}
                  poster={item.poster}
                  className="pl-media-item"
                  controls
                  playsInline
                  preload="metadata"
                  aria-label={`${item.alt} (fictional)`}
                  onError={() => gone(item.url)}
                />
              ))}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
