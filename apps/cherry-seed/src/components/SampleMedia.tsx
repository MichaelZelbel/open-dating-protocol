import { useState } from "react";
import type { SampleGallery } from "@/protocol/types";

// A fictional sample's pictures and short videos. They live in the sample's own Open Dating
// account; Cherishly's server reads them back out of it for every view and keeps no copy
// (src/lib/open-dating/sample-media.ts). A member's own gallery is SpaceMedia, read by their
// browser with their own account.
//
// A picture or video whose source cannot be reached right now is left out rather than shown
// broken, and if that leaves nothing the section says so.
//
// `mainPicture` is the address the portrait at the top of the page already shows; the gallery
// leaves that one picture out.
export function SampleMedia({
  media,
  mainPicture = "",
}: {
  media: SampleGallery;
  mainPicture?: string;
}) {
  const [unreachable, setUnreachable] = useState<string[]>([]);
  const gone = (url: string) =>
    setUnreachable((list) => (list.includes(url) ? list : [...list, url]));
  const mainAt = mainPicture ? media.images.findIndex((item) => item.url === mainPicture) : -1;
  const pictures = media.images.filter((_, position) => position !== mainAt);
  const images = pictures.filter((item) => !unreachable.includes(item.url));
  const videos = media.videos.filter((item) => !unreachable.includes(item.url));
  const declared = pictures.length + media.videos.length;
  // The main picture was the only thing in the gallery: no empty heading.
  if (mainAt >= 0 && declared === 0) return null;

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
