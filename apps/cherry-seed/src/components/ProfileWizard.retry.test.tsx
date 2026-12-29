import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DRAFT_KEY } from "@/lib/draft";
import { draftFromGenders } from "@/lib/genders";
import type { State } from "@/protocol/types";
import { madeUpState } from "@/test/made-up-state";

// Creating a profile whose gallery fails to upload (a dropped mobile connection, a rate limit):
// the profile is made, the files stay, and pressing the button again saves the gallery only. It
// never tries to create the profile a second time, which the database refuses (an account has one).
const mocks = vi.hoisted(() => ({
  demo: {} as Record<string, unknown>,
  navigate: vi.fn(),
  saveGallery: vi.fn(),
  picture: null as File | null,
}));
vi.mock("@/state/demo", () => ({ useDemo: () => mocks.demo }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useBlocker: () => {},
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock("@/lib/open-dating/gallery", () => ({
  MAX_GALLERY_IMAGES: 8,
  MAX_GALLERY_VIDEOS: 2,
  readGallery: vi.fn(() => new Promise(() => {})),
  releaseGallery: vi.fn(),
  saveGallery: mocks.saveGallery,
  videoDurationMs: vi.fn(),
  videoPoster: vi.fn(),
}));
// the pictures chosen while creating, kept in this browser
vi.mock("@/lib/open-dating/draft-media", () => ({
  readMediaDraft: () =>
    Promise.resolve(mocks.picture ? { images: [mocks.picture], videos: [] } : null),
  writeMediaDraft: () => Promise.resolve(),
}));
vi.mock("@/lib/cherishly/local-leftovers", () => ({
  discardForeignDrafts: () => Promise.resolve(false),
  draftsAreForeign: () => false,
  stampDrafts: () => {},
}));
vi.mock("@/lib/cherishly/use-login-id", () => ({ useLoginId: () => "login-sam" }));

import { ProfileWizard } from "./ProfileWizard";

// Sam has signed up and has no account details or profile yet; finishing makes both, for Sam
// alone, as the draft says.
const demoState = madeUpState(new Date());
const after: State = {
  ...demoState,
  households: demoState.households.map((h) =>
    h.id === "hh_sam_alex"
      ? { ...h, kind: "single", people: h.people.filter((p) => p.id === "p_sam") }
      : h,
  ),
};
const before: State = {
  ...after,
  households: after.households.filter((h) => h.id !== "hh_sam_alex"),
  listings: after.listings.filter((l) => l.household_id !== "hh_sam_alex"),
};
const sam = {
  person_id: "p_sam",
  name: "Sam",
  email: "sam@example.com",
  finished: true,
  household_id: null,
};

function wordsStepDraft() {
  const draft = {
    kind: "single",
    me: { name: "Sam", genders: draftFromGenders(["Man"]) },
    partners: [],
    meet: ["Woman"],
    couple_mix: [],
    open_to: ["dating"],
    where: ["vrchat"],
    city: "",
    radius: 30,
    other_vr: "",
    game: "",
    when: "open",
    from: "",
    to: "",
    headline: "",
    note: "",
    boundaries: [],
    about: "Hello.",
    home_base: "",
    noteMoved: false,
  };
  localStorage.setItem(DRAFT_KEY, JSON.stringify({ draft, step: 7, stepId: "words" }));
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  wordsStepDraft();
  mocks.picture = new File(["x"], "beach.png", { type: "image/png" });
  const finish = vi.fn(() => {
    // the profile and its account details exist now, as the reload after finishing shows
    mocks.demo = { ...mocks.demo, state: after, me: { ...sam, household_id: "hh_sam_alex" } };
    return Promise.resolve({ ok: true, household_id: "hh_sam_alex", listing_id: "l_sam" });
  });
  mocks.demo = {
    state: before,
    now: new Date(),
    me: sam,
    ready: true,
    finish,
    run: vi.fn(() => ({ ok: true })),
    reload: vi.fn(() => Promise.resolve()),
    notify: vi.fn(),
  };
});

describe("creating a profile when the gallery upload fails", () => {
  it("saves only the gallery on the next press, never a second profile", async () => {
    mocks.saveGallery
      .mockRejectedValueOnce(new Error("The upload was interrupted."))
      .mockResolvedValueOnce(undefined);
    render(<ProfileWizard mode="create" />);
    fireEvent.click(await screen.findByRole("button", { name: "Create your profile" }));
    await waitFor(() => expect(mocks.saveGallery).toHaveBeenCalledTimes(1));
    const finish = mocks.demo["finish"] as ReturnType<typeof vi.fn>;
    expect(finish).toHaveBeenCalledTimes(1);
    const notify = mocks.demo["notify"] as ReturnType<typeof vi.fn>;
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        expect.stringMatching(/Your profile is made, but its gallery was not saved/),
        "stays",
      ),
    );
    expect(mocks.navigate).not.toHaveBeenCalled();

    // the files are still here, and the button now saves the gallery
    const again = await screen.findByRole("button", { name: "Save the gallery again" });
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    await act(async () => {
      fireEvent.click(again);
    });
    await waitFor(() => expect(mocks.saveGallery).toHaveBeenCalledTimes(2));
    expect(finish).toHaveBeenCalledTimes(1);
    const [retry] = mocks.saveGallery.mock.calls[1] as [{ newImages: File[] }];
    expect(retry.newImages.map((file) => file.name)).toEqual(["beach.png"]);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ to: "/browse" }));
    expect(notify).toHaveBeenLastCalledWith(
      "Your profile is on. These are the profiles that fit you.",
      "short",
    );
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it("says so when About you was not saved, and saves it before the gallery on the next press", async () => {
    // an account with its details but without a profile
    const bare = {
      ...after,
      listings: before.listings,
      households: after.households.map((h) =>
        h.id === "hh_sam_alex" ? { ...h, about: "", home_base: "" } : h,
      ),
    };
    const run = vi
      .fn()
      .mockReturnValueOnce({
        ok: true,
        answer: Promise.resolve({ ok: false, code: "network", error: "No connection." }),
      })
      .mockReturnValueOnce({ ok: true, answer: Promise.resolve({ ok: true }) });
    mocks.demo = {
      ...mocks.demo,
      state: bare,
      me: { ...sam, household_id: "hh_sam_alex" },
      run,
    };
    mocks.saveGallery.mockResolvedValue(undefined);
    render(<ProfileWizard mode="create" />);
    fireEvent.click(await screen.findByRole("button", { name: "Create your profile" }));
    expect(await screen.findByText(/what you wrote about yourself was not saved/)).toBeTruthy();
    expect(mocks.saveGallery).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(localStorage.getItem(DRAFT_KEY)).toContain("Hello.");

    fireEvent.click(await screen.findByRole("button", { name: "Save again" }));
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ to: "/browse" }));
    expect(run).toHaveBeenLastCalledWith({
      type: "updateProfile",
      about: "Hello.",
      home_base: "",
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(mocks.demo["finish"]).toHaveBeenCalledTimes(1);
    expect(mocks.saveGallery).toHaveBeenCalledTimes(1);
  });

  it("sends a person whose account has its profile already to that profile", async () => {
    const finish = vi.fn(() =>
      Promise.resolve({
        ok: false,
        code: "has_profile",
        error:
          "Your account has a profile already, and an account has one. Change it in My profile.",
      }),
    );
    mocks.demo = { ...mocks.demo, finish };
    render(<ProfileWizard mode="create" />);
    fireEvent.click(await screen.findByRole("button", { name: "Create your profile" }));
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({ to: "/profile", replace: true }),
    );
    expect(mocks.demo["notify"]).toHaveBeenCalledWith(expect.stringMatching(/My profile/), "stays");
    expect(mocks.saveGallery).not.toHaveBeenCalled();
  });
});
