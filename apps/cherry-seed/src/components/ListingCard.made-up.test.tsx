import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { MADE_UP_NOTICE } from "@/protocol/rules";
import type { Household, Listing } from "@/protocol/types";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

import { ListingCard } from "./ListingCard";

const NOW = new Date("2026-12-07T12:00:00Z");

const household = (extra: Partial<Household>): Household => ({
  id: "hh_1",
  kind: "single",
  display_name: "Kit",
  people: [
    { id: "p_1", name: "Kit", age: 30, genders: ["Woman"], boundaries: [], interests: [], joined: false, verified: false },
  ],
  about: "",
  picture: "",
  picture_kind: "none",
  verified: false,
  last_active: NOW.toISOString(),
  ...extra,
});

const listing: Listing = {
  id: "li_1",
  household_id: "hh_1",
  meet: ["Man"],
  open_to: ["dating"],
  where: ["vrchat"],
  headline: "A profile",
  note: "Words.",
  boundaries: [],
  when: { kind: "now", until: "2026-12-07T18:00:00Z" },
  status: "on",
  posted_via: "person",
  created_at: NOW.toISOString(),
  last_confirmed_at: NOW.toISOString(),
};

describe("a made-up profile's card", () => {
  it("says it is made up and nobody is active, with no last-active time and no 'On now'", () => {
    render(<ListingCard listing={listing} household={household({ example: true, sample: true })} now={NOW} />);
    expect(screen.getByText("Fictional sample")).toBeTruthy();
    expect(screen.getByText(MADE_UP_NOTICE)).toBeTruthy();
    expect(MADE_UP_NOTICE).toBe("Made up, nobody is active here");
    expect(screen.queryByText(/^Active /)).toBeNull();
    expect(screen.queryByText("On now")).toBeNull();
    expect(screen.queryByText(/Available now/)).toBeNull();
    expect(screen.queryByText("Not verified")).toBeNull();
  });

  it("a real profile keeps its last-active time and has no such notice", () => {
    render(<ListingCard listing={listing} household={household({})} now={NOW} />);
    expect(screen.queryByText(MADE_UP_NOTICE)).toBeNull();
    expect(screen.getByText(/^Active /)).toBeTruthy();
  });
});

describe("the words a person saved", () => {
  it("show as written on a single card and a couple's card", () => {
    const person = (id: string, name: string, genders: string[]) => ({
      id, name, age: 30, genders, boundaries: [], interests: [], joined: false, verified: false,
    });
    const { container, rerender } = render(
      <ListingCard
        listing={listing}
        household={household({ people: [person("p_1", "Mira", ["Woman"])] })}
        now={NOW}
      />,
    );
    expect(container.textContent).toContain("Mira, 30, Woman");
    expect(container.textContent).not.toContain("woman");
    rerender(
      <ListingCard
        listing={listing}
        household={household({
          kind: "couple",
          display_name: "Nina & Paul",
          people: [person("p_2", "Nina", ["Woman"]), person("p_3", "Paul", ["Man"])],
        })}
        now={NOW}
      />,
    );
    expect(container.textContent).toContain("(Woman)");
    expect(container.textContent).toContain("(Man)");
  });
});
