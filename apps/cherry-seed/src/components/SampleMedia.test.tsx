import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Household, Listing } from "@/protocol/types";
import { ListingCard, Portrait } from "./ListingCard";
import { SampleMedia } from "./SampleMedia";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

const NOW = new Date("2026-11-16T12:00:00Z");
const LEAD = "https://backend.test/functions/v1/odp-bind/sample-media/3/image/0";
const SECOND = "https://backend.test/functions/v1/odp-bind/sample-media/3/image/1";
const CLIP = "https://backend.test/functions/v1/odp-bind/sample-media/3/video/0";
const POSTER = "https://backend.test/functions/v1/odp-bind/sample-media/3/poster/0";

// A fictional sample as a signed-out visitor receives it: no account in this browser, no copy in
// Cherishly, and its pictures read back out of its own Space by Cherishly's server.
function sample(extra: Partial<Household> = {}): Household {
  return {
    id: "hh_odp_sample_03",
    kind: "single",
    display_name: "Nadia",
    people: [
      {
        id: "p_odp_sample_03",
        name: "Nadia",
        age: 34,
        genders: ["Woman"],
        boundaries: [],
        interests: [],
        joined: false,
        verified: false,
      },
    ],
    about: "Made up for Cherishly.",
    picture: LEAD,
    picture_kind: "photo",
    verified: false,
    last_active: NOW.toISOString(),
    example: true,
    sample: true,
    sample_media: {
      images: [
        { url: LEAD, alt: "Nadia on a balcony", kind: "photo" },
        { url: SECOND, alt: "Nadia's avatar", kind: "avatar" },
      ],
      videos: [{ url: CLIP, poster: POSTER, alt: "Nadia saying hello", duration_ms: 8200 }],
    },
    ...extra,
  };
}

const listing: Listing = {
  id: "li_odp_sample_03",
  household_id: "hh_odp_sample_03",
  meet: ["Man"],
  open_to: ["dating"],
  where: ["vrchat"],
  headline: "A fictional sample profile",
  note: "Made up for Cherishly.",
  boundaries: [],
  when: { kind: "open" },
  status: "on",
  posted_via: "person",
  created_at: NOW.toISOString(),
  last_confirmed_at: NOW.toISOString(),
} as Listing;

describe("a signed-out visitor sees the samples' own pictures", () => {
  it("shows the picture on the card, from the sample's own Space", () => {
    render(<ListingCard listing={listing} household={sample()} now={NOW} />);
    const picture = screen.getByAltText(/Nadia, photo picture \(fictional\)/);
    expect(picture.getAttribute("src")).toBe(LEAD);
  });

  it("falls back to the honest blank portrait when the source cannot be reached", () => {
    render(<Portrait h={sample()} />);
    fireEvent.error(screen.getByAltText(/Nadia, photo picture/));
    expect(screen.getByLabelText("Nadia, no picture")).toBeTruthy();
    expect(screen.queryByAltText(/Nadia, photo picture/)).toBeNull();
  });

  it("keeps the blank portrait for a sample that holds no picture", () => {
    render(<Portrait h={sample({ picture: "", picture_kind: "none" })} />);
    expect(screen.getByLabelText("Nadia, no picture")).toBeTruthy();
  });

  it("shows the whole gallery on the profile, pictures and video", () => {
    render(<SampleMedia media={sample().sample_media!} />);
    expect(screen.getByAltText("Nadia on a balcony (fictional)").getAttribute("src")).toBe(LEAD);
    expect(screen.getByAltText("Nadia's avatar (fictional)").getAttribute("src")).toBe(SECOND);
    const clip = screen.getByLabelText("Nadia saying hello (fictional)");
    expect(clip.getAttribute("src")).toBe(CLIP);
    expect(clip.getAttribute("poster")).toBe(POSTER);
    expect(screen.getByRole("heading", { name: "Gallery" })).toBeTruthy();
  });

  it("leaves out one picture it cannot reach and keeps the rest", () => {
    render(<SampleMedia media={sample().sample_media!} />);
    fireEvent.error(screen.getByAltText("Nadia on a balcony (fictional)"));
    expect(screen.queryByAltText("Nadia on a balcony (fictional)")).toBeNull();
    expect(screen.getByAltText("Nadia's avatar (fictional)")).toBeTruthy();
  });

  it("says a sample keeps no media rather than pretending it has some", () => {
    render(<SampleMedia media={{ images: [], videos: [] }} />);
    expect(screen.getByText(/nothing in its gallery yet/)).toBeTruthy();
  });

  it("says the source could not be read when everything it declares fails", () => {
    render(
      <SampleMedia media={{ images: [{ url: LEAD, alt: "One", kind: "photo" }], videos: [] }} />,
    );
    fireEvent.error(screen.getByAltText("One (fictional)"));
    expect(screen.getByText(/gallery could not be loaded/)).toBeTruthy();
  });
  describe("the main picture is shown once", () => {
    it("leaves out the picture the portrait already shows, and keeps the rest", () => {
      render(<SampleMedia media={sample().sample_media!} mainPicture={LEAD} />);
      expect(screen.queryByAltText("Nadia on a balcony (fictional)")).toBeNull();
      expect(screen.getByAltText("Nadia's avatar (fictional)")).toBeTruthy();
      expect(screen.getByLabelText("Nadia saying hello (fictional)")).toBeTruthy();
    });

    it("drops nothing when the profile shows no main picture", () => {
      render(<SampleMedia media={sample().sample_media!} mainPicture="" />);
      expect(screen.getByAltText("Nadia on a balcony (fictional)")).toBeTruthy();
      expect(screen.getByAltText("Nadia's avatar (fictional)")).toBeTruthy();
    });

    it("shows no Gallery section when the main picture is the only thing in it", () => {
      const { container } = render(
        <SampleMedia
          media={{ images: [{ url: LEAD, alt: "One", kind: "photo" }], videos: [] }}
          mainPicture={LEAD}
        />,
      );
      expect(container.textContent).toBe("");
    });

    it("still shows a video when the main picture is the only picture", () => {
      render(
        <SampleMedia
          media={{
            images: [{ url: LEAD, alt: "One", kind: "photo" }],
            videos: [{ url: CLIP, poster: POSTER, alt: "Clip", duration_ms: 5000 }],
          }}
          mainPicture={LEAD}
        />,
      );
      expect(screen.getByRole("heading", { name: "Gallery" })).toBeTruthy();
      expect(screen.getByLabelText("Clip (fictional)")).toBeTruthy();
      expect(screen.queryByAltText("One (fictional)")).toBeNull();
    });

    it("says the rest could not be loaded when only the other pictures fail", () => {
      render(
        <SampleMedia
          media={{
            images: [
              { url: LEAD, alt: "One", kind: "photo" },
              { url: SECOND, alt: "Two", kind: "photo" },
            ],
            videos: [],
          }}
          mainPicture={LEAD}
        />,
      );
      fireEvent.error(screen.getByAltText("Two (fictional)"));
      expect(screen.getByText(/gallery could not be loaded/)).toBeTruthy();
    });
  });
});
