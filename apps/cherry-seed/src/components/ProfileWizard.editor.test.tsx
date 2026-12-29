import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Listing, State } from "@/protocol/types";
import { madeUpState } from "@/test/made-up-state";

// My profile, the page that changes a profile: nothing a person typed or chose is lost without a
// word. Not a word typed but not added, not a choice in a panel with a save button of its own, not
// a change when they go to another page.
const mocks = vi.hoisted(() => ({
  demo: {} as Record<string, unknown>,
  blocker: vi.fn(),
  sharing: { read: vi.fn(), save: vi.fn() },
  gallery: vi.fn(),
  intimate: { load: vi.fn(), save: vi.fn() },
}));
vi.mock("@/state/demo", () => ({ useDemo: () => mocks.demo }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useBlocker: mocks.blocker,
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock("@/lib/open-dating/gallery", () => ({
  MAX_GALLERY_IMAGES: 12,
  MAX_GALLERY_VIDEOS: 3,
  readGallery: mocks.gallery,
  releaseGallery: vi.fn(),
  saveGallery: () => Promise.resolve(),
  videoDurationMs: vi.fn(),
  videoPoster: vi.fn(),
}));
vi.mock("@/lib/open-dating/draft-media", () => ({
  readMediaDraft: () => Promise.resolve(null),
  writeMediaDraft: () => Promise.resolve(),
}));
vi.mock("@/lib/cherishly/local-leftovers", () => ({
  discardForeignDrafts: () => Promise.resolve(false),
  draftsAreForeign: () => false,
  stampDrafts: () => {},
}));
vi.mock("@/lib/cherishly/use-login-id", () => ({ useLoginId: () => "login-sam" }));
vi.mock("@/lib/open-dating/app-id", () => ({ fetchAppId: () => Promise.resolve("cherishly") }));
vi.mock("@/lib/open-dating/profile-sharing", () => ({
  readProfileSharing: mocks.sharing.read,
  saveProfileSharing: mocks.sharing.save,
}));
vi.mock("@/lib/cherishly/api", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  myIntimateTags: mocks.intimate.load,
  saveIntimateTags: mocks.intimate.save,
}));

import { DRAFT_KEY } from "@/lib/draft";
import { ProfileWizard } from "./ProfileWizard";

// the whole form is drawn in every test, which takes a slow computer a while
vi.setConfig({ testTimeout: 20_000 });

const demoState = madeUpState(new Date());
const listing: Listing = {
  id: "l_sam",
  household_id: "hh_sam_alex",
  meet: ["Woman"],
  open_to: ["friendship"],
  where: ["in_person"],
  city: "Graz",
  radius_km: 30,
  headline: "Friendship",
  note: "",
  boundaries: ["talk first"],
  when: { kind: "open" },
  status: "on",
  posted_via: "person",
  created_at: "2026-01-01T00:00:00.000Z",
  last_confirmed_at: "2026-01-01T00:00:00.000Z",
};
const state: State = {
  ...demoState,
  households: demoState.households.map((h) =>
    h.id === "hh_sam_alex"
      ? {
          ...h,
          odp_did: "did:plc:sam",
          people: h.people.map((p) =>
            p.id === "p_sam" ? p : { ...p, joined: false, age: 0, tags: [], interests: [] },
          ),
        }
      : h,
  ),
  listings: [...demoState.listings.filter((l) => l.household_id !== "hh_sam_alex"), listing],
};

type Sent = {
  listing: { boundaries: string[]; radius_km?: number };
  household: { me: { interests?: string[] }; partners: { interests?: string[]; age?: number }[] };
};
const finish = vi.fn();
const notify = vi.fn();
const run = vi.fn();
const sent = () => (finish.mock.calls[0] as [Sent])[0];

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  finish.mockResolvedValue({ ok: true, household_id: "hh_sam_alex", listing_id: "l_sam" });
  mocks.gallery.mockResolvedValue({
    snapshot: { images: [], videos: [] },
    images: [],
    videos: [],
  });
  mocks.sharing.read.mockResolvedValue({
    ok: true,
    sharing: { mode: "cherishly-only", appIds: [] },
    apps: [{ id: "cherishly", name: "Cherishly" }],
  });
  mocks.intimate.load.mockResolvedValue({
    ok: true,
    settings: { tags: [], show: false, visibility: "nobody", appIds: [] },
    apps: [{ id: "cherishly", name: "Cherishly" }],
  });
  mocks.demo = {
    state,
    now: new Date(),
    me: { person_id: "p_sam", name: "Sam", finished: true, household_id: "hh_sam_alex" },
    ready: true,
    finish,
    run,
    reload: vi.fn(() => Promise.resolve()),
    notify,
  };
});

// a role query reads the whole long page each time and is slow here
const button = (name: string) => screen.getByText(name, { selector: "button" });

async function open() {
  render(<ProfileWizard mode="edit" />);
  await screen.findByText("All connected apps");
  await waitFor(() => expect(screen.queryByText("Loading your gallery…")).toBeNull());
}
const save = async () => {
  await act(async () => {
    fireEvent.click(button("Save my profile"));
  });
};
const focused = async (field: HTMLElement) =>
  waitFor(() => expect(document.activeElement).toBe(field));
/** what the page last told the router: does leaving ask first? */
const asks = () => mocks.blocker.mock.lastCall?.[0].disabled === false;

describe("words typed but not added", () => {
  it("saves a boundary and an interest without a press on Add", async () => {
    await open();
    fireEvent.change(screen.getByLabelText("Add your own boundary"), {
      target: { value: "  only on weekends " },
    });
    fireEvent.change(screen.getByLabelText("Your own words"), {
      target: { value: "sourdough" },
    });
    await save();
    expect(sent().listing.boundaries).toEqual(["talk first", "only on weekends"]);
    expect(sent().household.me.interests).toContain("sourdough");
  });

  it("stops and says why when a typed boundary is too long", async () => {
    await open();
    expect(screen.getByText("Up to 12 boundaries, each up to 60 characters.")).toBeVisible();
    const field = screen.getByLabelText("Add your own boundary");
    fireEvent.change(field, { target: { value: "x".repeat(61) } });
    await save();
    expect(finish).not.toHaveBeenCalled();
    expect(
      screen.getAllByText("Keep a boundary short, up to 60 characters.", { exact: false })[0],
    ).toBeVisible();
    await focused(field);
    expect(field).toHaveValue("x".repeat(61));
  });

  it("does not take a thirteenth boundary, and says so", async () => {
    await open();
    const field = screen.getByLabelText("Add your own boundary");
    const add = within(field.closest("fieldset")!).getByRole("button", { name: "Add" });
    for (let i = 2; i <= 13; i += 1) {
      fireEvent.change(field, { target: { value: `boundary ${i}` } });
      fireEvent.click(add);
    }
    expect(
      screen.getByText("You can have 12 boundaries. Remove one to add another."),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "boundary 13" })).toBeNull();
    expect(field).toHaveValue("boundary 13");
  });

  it("keeps an interest with the person it was typed for", async () => {
    await open();
    fireEvent.change(screen.getByLabelText("Choose public tags for"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Your own words"), {
      target: { value: "chess boxing" },
    });
    fireEvent.change(screen.getByLabelText("Choose public tags for"), { target: { value: "-1" } });
    expect(screen.getByLabelText("Your own words")).toHaveValue("");
    await save();
    expect(sent().household.partners[0]?.interests).toEqual(["chess boxing"]);
    expect(sent().household.me.interests ?? []).not.toContain("chess boxing");
  });
});

describe("before the profile was read anew", () => {
  it("asks for neither the gallery nor the sharing choices, and then once for each", async () => {
    const { unmount } = render(<ProfileWizard mode="edit" waiting />);
    expect(await screen.findByText("Loading sharing choices…")).toBeVisible();
    expect(screen.getByText("Loading your gallery…")).toBeVisible();
    unmount();
    expect([mocks.gallery, mocks.sharing.read].map((ask) => ask.mock.calls.length)).toEqual([0, 0]);
    await open();
    expect([mocks.gallery, mocks.sharing.read].map((ask) => ask.mock.calls.length)).toEqual([1, 1]);
  });
});

describe("a gallery that does not load", () => {
  it("says so in plain words and has a button to try again", async () => {
    mocks.gallery.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<ProfileWizard mode="edit" />);
    expect(await screen.findByText(/could not reach its server/)).toBeVisible();
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getAllByText("Try again", { selector: "button" })[0]!);
    });
    await waitFor(() => expect(mocks.gallery).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(/could not reach its server/)).toBeNull());
  });
});

describe("a profile that this browser has no link for", () => {
  it("is saved like any other: hidden, or never connected to its account", async () => {
    mocks.demo = {
      ...mocks.demo,
      state: {
        ...state,
        households: state.households.map(({ odp_did: _none, ...household }) => household),
      },
    };
    await open();
    await save();
    expect(finish).toHaveBeenCalledOnce();
  });
});

describe("creating a profile", () => {
  it("takes a typed interest along to the next question", async () => {
    mocks.demo = { ...mocks.demo, me: null };
    // a draft an older version kept: its distance is a number
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ draft: { kind: "single", radius: 40 }, step: 0, stepId: "tags" }),
    );
    render(<ProfileWizard mode="create" />);
    fireEvent.change(await screen.findByLabelText("Your own words"), {
      target: { value: "sourdough" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByRole("heading", { name: "Your words" });
    const kept = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "{}") as {
      draft: { me: { interests: string[] }; radius: string };
    };
    expect(kept.draft.me.interests).toEqual(["sourdough"]);
    expect(kept.draft.radius).toBe("40");
  });
});

describe("numbers", () => {
  it("lets the distance be emptied and typed again, and saves what was typed", async () => {
    await open();
    const field = screen.getByLabelText("How far, in km");
    fireEvent.change(field, { target: { value: "" } });
    expect(field).toHaveValue(null);
    await save();
    expect(finish).not.toHaveBeenCalled();
    expect(screen.getAllByText(/Write a number of km from 1 to 500/)[0]).toBeVisible();
    await focused(field);
    fireEvent.change(field, { target: { value: "50" } });
    await save();
    expect(sent().listing.radius_km).toBe(50);
  });

  it.each(["17", "121"])("names the person whose age cannot be right (%s)", async (age) => {
    await open();
    const field = screen.getByLabelText("Age (optional)");
    fireEvent.change(field, { target: { value: age } });
    await save();
    expect(finish).not.toHaveBeenCalled();
    expect(screen.getAllByText(/Check the age of Alex\. It can be 18 to 120\./)[0]).toBeVisible();
    await focused(field);
  });
});

describe("the panels with a save button of their own", () => {
  it("stops while where the profile appears is not saved, and goes on once it is", async () => {
    mocks.sharing.save.mockResolvedValue({
      ok: true,
      sharing: { mode: "all", appIds: [] },
      apps: [{ id: "cherishly", name: "Cherishly" }],
    });
    await open();
    fireEvent.click(screen.getByLabelText(/All connected apps/));
    await save();
    expect(finish).not.toHaveBeenCalled();
    const said = /You changed where your profile appears but did not save it/;
    expect(screen.getAllByText(said)[0]).toBeVisible();
    const saveSharing = button("Save sharing choices");
    await focused(saveSharing);
    await act(async () => {
      fireEvent.click(saveSharing);
    });
    expect(screen.queryByText(said)).toBeNull();
    await save();
    expect(finish).toHaveBeenCalledOnce();
  });

  it("opens the closed intimate tags again when a choice there is not saved", async () => {
    await open();
    const details = screen.getByText("Your intimate tags (optional)").closest("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    const show = await screen.findByRole("checkbox", { name: /Show intimate tags/ });
    fireEvent.click(show);
    details.open = false;
    await save();
    expect(finish).not.toHaveBeenCalled();
    expect(
      screen.getAllByText(/You changed your intimate tags but did not save them/)[0],
    ).toBeInTheDocument();
    await waitFor(() => expect(details.open).toBe(true));
    // set back to what it was: nothing is waiting any more
    fireEvent.click(show);
    await save();
    expect(finish).toHaveBeenCalledOnce();
  });
});

describe("leaving with changes", () => {
  it("asks only when something differs from what is saved", async () => {
    await open();
    expect(asks()).toBe(false);
    const about = screen.getByLabelText("About you (optional)");
    const before = (about as HTMLTextAreaElement).value;
    fireEvent.change(about, { target: { value: "Something new." } });
    expect(asks()).toBe(true);
    fireEvent.change(about, { target: { value: before } });
    expect(asks()).toBe(false);
    fireEvent.change(screen.getByLabelText("Add your own boundary"), { target: { value: "a" } });
    expect(asks()).toBe(true);
    fireEvent.change(screen.getByLabelText("Add your own boundary"), { target: { value: "" } });
    fireEvent.click(screen.getByLabelText(/All connected apps/));
    expect(asks()).toBe(true);
  });

  it("does not ask after a save", async () => {
    await open();
    fireEvent.change(screen.getByLabelText("About you (optional)"), { target: { value: "New." } });
    await save();
    await waitFor(() => expect(notify).toHaveBeenCalledWith("Your profile is saved.", "short"));
    await waitFor(() => expect(asks()).toBe(false));
  });

  it("leaves when the person says so, and stays otherwise", async () => {
    await open();
    const ask = mocks.blocker.mock.lastCall?.[0].shouldBlockFn as (to: {
      current: { pathname: string };
      next: { pathname: string };
    }) => boolean;
    const away = { current: { pathname: "/profile" }, next: { pathname: "/browse" } };
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    expect(ask(away)).toBe(true);
    confirm.mockReturnValue(true);
    expect(ask(away)).toBe(false);
    confirm.mockClear();
    expect(ask({ ...away, next: { pathname: "/profile" } })).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("hiding the profile", () => {
  it("says it is hidden only once the server has it", async () => {
    let answer: (a: { ok: boolean }) => void = () => {};
    run.mockReturnValue({ ok: true, answer: new Promise((done) => (answer = done)) });
    await open();
    fireEvent.click(button("Hide from Browse"));
    expect(notify).not.toHaveBeenCalled();
    expect(button("Hide from Browse")).toBeDisabled();
    await act(async () => answer({ ok: true }));
    expect(notify).toHaveBeenCalledWith("Your profile is hidden. Nobody new finds it in Browse.");
  });

  it("does not say so when the server refused", async () => {
    run.mockReturnValue({
      ok: true,
      answer: Promise.resolve({ ok: false, error: "No.", code: "x" }),
    });
    await open();
    await act(async () => {
      fireEvent.click(button("Hide from Browse"));
    });
    expect(notify).not.toHaveBeenCalled();
  });
});
