import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MASSAGE_TANTRA_NOTE } from "@/protocol/matching";
import type { Listing } from "@/protocol/types";
import { ListingFacts } from "./ListingCard";

const listing = (open_to: Listing["open_to"]): Listing => ({
  id: "li_1",
  household_id: "hh_1",
  meet: [],
  open_to,
  where: ["vrchat"],
  headline: "x",
  note: "",
  boundaries: [],
  when: { kind: "open" },
  status: "on",
  posted_via: "person",
  created_at: "2026-11-23T00:00:00.000Z",
  last_confirmed_at: "2026-11-23T00:00:00.000Z",
});

describe("ListingFacts", () => {
  it("says massage and tantra is never paid when the profile is open to it", () => {
    render(<ListingFacts listing={listing(["friendship", "massage_tantra"])} />);
    expect(screen.getByText(MASSAGE_TANTRA_NOTE)).toBeTruthy();
    expect(MASSAGE_TANTRA_NOTE).toMatch(/money/i);
  });

  it("shows no such note otherwise", () => {
    render(<ListingFacts listing={listing(["friendship"])} />);
    expect(screen.queryByText(MASSAGE_TANTRA_NOTE)).toBeNull();
  });
});
