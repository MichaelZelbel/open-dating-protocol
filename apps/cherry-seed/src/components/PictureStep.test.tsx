import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GalleryImage, GalleryVideo } from "@/lib/open-dating/gallery";
import { PictureStep } from "./ProfileWizard";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useBlocker: () => {},
  Link: ({ children }: { children: unknown }) => children,
}));
vi.mock("@/state/demo", () => ({ useDemo: () => ({}) }));

const saved = (name: string, kind = "photo"): GalleryImage => ({
  record: { image: { ref: { $link: name } }, kind },
  url: `blob:${name}`,
});

function Harness({
  images,
  extras = [],
  picKind = "photo" as const,
  onState,
}: {
  images: GalleryImage[];
  extras?: File[];
  picKind?: "photo" | "avatar" | "game_character";
  onState?: (s: {
    saved: GalleryImage[];
    extras: File[];
    kind: string;
    promote?: boolean | undefined;
  }) => void;
}) {
  const [pic, setPic] = useState({
    blob: null as Blob | null,
    url: images[0]?.url ?? "",
    kind: picKind,
    remove: false,
    promote: false,
  });
  const [savedImages, setSavedImages] = useState(images);
  const [extraImages, setExtraImages] = useState<File[]>(extras);
  const [videos, setVideos] = useState<File[]>([]);
  const [savedVideos, setSavedVideos] = useState<GalleryVideo[]>([]);
  onState?.({ saved: savedImages, extras: extraImages, kind: pic.kind, promote: pic.promote });
  return (
    <PictureStep
      pic={pic}
      setPic={setPic as never}
      initials="M"
      optional={false}
      extraImages={extraImages}
      setExtraImages={setExtraImages}
      videos={videos}
      setVideos={setVideos}
      savedImages={savedImages}
      setSavedImages={setSavedImages}
      savedVideos={savedVideos}
      setSavedVideos={setSavedVideos}
      galleryReady
      galleryError=""
      onGalleryRetry={() => {}}
      onBusy={() => {}}
    />
  );
}

const sources = () => screen.getAllByRole("img").map((img) => img.getAttribute("src"));

describe("choosing the main picture from the gallery", () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => "blob:new");
    URL.revokeObjectURL = vi.fn();
  });

  it("offers the button on every gallery picture and none on the main picture", () => {
    render(<Harness images={[saved("a"), saved("b"), saved("c")]} />);
    expect(
      screen.getAllByRole("button", { name: /Make saved picture \d the main picture/ }),
    ).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: "Make saved picture 2 the main picture" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Make saved picture 3 the main picture" }),
    ).toBeTruthy();
  });

  it("shows the chosen picture as main, the former main picture in the gallery, and nothing twice", () => {
    let latest: { saved: GalleryImage[]; kind: string } | null = null;
    render(
      <Harness
        images={[saved("a", "photo"), saved("b", "avatar"), saved("c")]}
        onState={(s) => (latest = s)}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Make saved picture 2 the main picture" }));
    const main = screen.getByAltText("Your main profile picture");
    expect(main.getAttribute("src")).toBe("blob:b");
    expect(sources().sort()).toEqual(["blob:a", "blob:b", "blob:c"]);
    // the kind chips now show the chosen picture's own kind
    const chips = within(screen.getByRole("group", { name: "Main picture is" }));
    expect(chips.getByRole("button", { name: "An avatar" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(chips.getByRole("button", { name: "A photo" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(latest!.saved.map((item) => item.url)).toEqual(["blob:b", "blob:a", "blob:c"]);
    expect(screen.getByRole("status").textContent).toMatch(/now your main picture/);
  });

  it("can make a new, not yet saved picture the main one without losing the saved main picture", async () => {
    const fresh = new File(["fresh"], "fresh.webp", { type: "image/webp" });
    let latest: { saved: GalleryImage[]; extras: File[]; promote?: boolean | undefined } | null =
      null;
    render(
      <Harness images={[saved("a"), saved("b")]} extras={[fresh]} onState={(s) => (latest = s)} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Make new picture 1 the main picture" }));
    await waitFor(() => expect(latest!.promote).toBe(true));
    expect(latest!.saved.map((item) => item.url)).toEqual(["blob:a", "blob:b"]);
    expect(latest!.extras).toEqual([fresh]);
    // saved pictures are all in the gallery now, and the promoted one is not offered again
    expect(
      screen.getByRole("button", { name: "Make saved picture 1 the main picture" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Make new picture/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Remove main picture" })).toBeTruthy();
  });
});
