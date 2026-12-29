import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OwnerSpaceMedia } from "./OwnerSpaceMedia";

const mocks = vi.hoisted(() => ({ readOwnerGallery: vi.fn(), readOwnerMedia: vi.fn() }));
vi.mock("@/lib/open-dating/owner-media", () => mocks);

describe("OwnerSpaceMedia", () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => "blob:picture");
    URL.revokeObjectURL = vi.fn();
    mocks.readOwnerMedia.mockReset();
    mocks.readOwnerMedia.mockResolvedValue(new Blob(["x"], { type: "image/png" }));
  });

  it("marks a picture the server keeps off the profile with its fixed sentence, and nothing else", async () => {
    mocks.readOwnerGallery.mockResolvedValue({
      images: [
        { index: 0, alt: "First", notShown: "It looks like an offer of something paid." },
        { index: 1, alt: "Second" },
      ],
      videos: [],
    });
    render(<OwnerSpaceMedia householdId="hh_a" />);
    expect(
      await screen.findByText(/The check did not pass this, so others do not see it/),
    ).toBeTruthy();
    expect(screen.getByText(/It looks like an offer of something paid/)).toBeTruthy();
    expect(screen.getAllByRole("img")).toHaveLength(2);
    expect(screen.getAllByText(/did not pass/)).toHaveLength(1);
  });

  it("tells the owner where the check stands for each picture and video, in one short line", async () => {
    mocks.readOwnerGallery.mockResolvedValue({
      images: [
        { index: 0, alt: "First", state: "shown" },
        { index: 1, alt: "Second", state: "checking" },
      ],
      videos: [
        { index: 0, alt: "Clip", state: "checking" },
        {
          index: 1,
          alt: "Other clip",
          state: "kept_off",
          notShown: "It looks like it shows explicit content, which Cherishly does not show.",
        },
      ],
    });
    render(<OwnerSpaceMedia householdId="hh_a" />);
    expect(await screen.findByText("Checked. Others see it with your profile.")).toBeTruthy();
    expect(
      screen.getAllByText("Being checked. Others will see it once the check has passed it."),
    ).toHaveLength(2);
    expect(
      screen.getAllByText(/The check did not pass this, so others do not see it/),
    ).toHaveLength(1);
    expect(screen.getByText(/It looks like it shows explicit content/)).toBeTruthy();
    expect(screen.getByLabelText("Clip")).toBeTruthy();
    expect(screen.getByLabelText("Other clip")).toBeTruthy();
    expect(screen.queryByText(/cannot check videos/)).toBeNull();
    expect(screen.queryByText(/Only you see this video/)).toBeNull();
  });

  it("shows no line at all to someone who is not the owner", async () => {
    mocks.readOwnerGallery.mockResolvedValue({
      images: [{ index: 0, alt: "First" }],
      videos: [{ index: 0, alt: "Clip" }],
    });
    render(<OwnerSpaceMedia householdId="hh_a" />);
    expect(await screen.findByLabelText("Clip")).toBeTruthy();
    expect(screen.queryByText(/Checked|Being checked|did not pass/)).toBeNull();
  });

  it("leaves out the main picture the portrait already shows, and shows the others", async () => {
    mocks.readOwnerGallery.mockResolvedValue({
      images: [
        { index: 0, alt: "Main" },
        { index: 1, alt: "Second" },
      ],
      videos: [],
    });
    render(<OwnerSpaceMedia householdId="hh_a" mainShown />);
    expect(await screen.findByAltText("Second")).toBeTruthy();
    expect(screen.queryByAltText("Main")).toBeNull();
    expect(mocks.readOwnerMedia).not.toHaveBeenCalledWith("hh_a", "image", 0, expect.anything());
  });

  it("shows every picture when the profile shows no main picture", async () => {
    mocks.readOwnerGallery.mockResolvedValue({
      images: [
        { index: 0, alt: "Main" },
        { index: 1, alt: "Second" },
      ],
      videos: [],
    });
    render(<OwnerSpaceMedia householdId="hh_a" />);
    expect(await screen.findByAltText("Second")).toBeTruthy();
    expect(screen.getByAltText("Main")).toBeTruthy();
  });

  it("does not repeat a main picture held back by the picture check: one line says so, the others stay", async () => {
    mocks.readOwnerGallery.mockResolvedValue({
      images: [
        { index: 0, alt: "Main", notShown: "It looks like an offer of something paid." },
        { index: 1, alt: "Second" },
      ],
      videos: [],
    });
    render(<OwnerSpaceMedia householdId="hh_a" mainShown />);
    expect(await screen.findByAltText("Second")).toBeTruthy();
    expect(screen.queryByAltText("Main")).toBeNull();
    expect(
      screen.getByText(/The check did not pass your main picture, so others do not see it/),
    ).toBeTruthy();
    expect(screen.getByText(/It looks like an offer of something paid/)).toBeTruthy();
  });

  it("says in one line that the main picture is being checked, and nothing once it passed", async () => {
    mocks.readOwnerGallery.mockResolvedValue({
      images: [
        { index: 0, alt: "Main", state: "checking" },
        { index: 1, alt: "Second", state: "shown" },
      ],
      videos: [],
    });
    const { unmount } = render(<OwnerSpaceMedia householdId="hh_a" mainShown />);
    expect(
      await screen.findByText(
        "Your main picture is being checked. Others will see it once the check has passed it.",
      ),
    ).toBeTruthy();
    unmount();
    mocks.readOwnerGallery.mockResolvedValue({
      images: [
        { index: 0, alt: "Main", state: "shown" },
        { index: 1, alt: "Second", state: "shown" },
      ],
      videos: [],
    });
    render(<OwnerSpaceMedia householdId="hh_a" mainShown />);
    expect(await screen.findByAltText("Second")).toBeTruthy();
    expect(screen.queryByText(/Your main picture/)).toBeNull();
  });

  it("keeps the section for that line when nothing else is left", async () => {
    mocks.readOwnerGallery.mockResolvedValue({
      images: [{ index: 0, alt: "Main", notShown: "It looks like an offer of something paid." }],
      videos: [],
    });
    render(<OwnerSpaceMedia householdId="hh_a" mainShown />);
    expect(await screen.findByText(/did not pass your main picture/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Gallery" })).toBeTruthy();
    expect(screen.queryByAltText("Main")).toBeNull();
  });

  it("shows no Gallery section when the main picture is the only thing in it", async () => {
    mocks.readOwnerGallery.mockResolvedValue({ images: [{ index: 0, alt: "Main" }], videos: [] });
    const { container } = render(<OwnerSpaceMedia householdId="hh_a" mainShown />);
    await waitFor(() => expect(mocks.readOwnerGallery).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.textContent).toBe("");
  });

  it("still shows a video when the main picture is the only picture", async () => {
    mocks.readOwnerGallery.mockResolvedValue({
      images: [{ index: 0, alt: "Main" }],
      videos: [{ index: 0, alt: "Clip" }],
    });
    render(<OwnerSpaceMedia householdId="hh_a" mainShown />);
    expect(await screen.findByLabelText("Clip")).toBeTruthy();
    expect(screen.queryByAltText("Main")).toBeNull();
  });
});
