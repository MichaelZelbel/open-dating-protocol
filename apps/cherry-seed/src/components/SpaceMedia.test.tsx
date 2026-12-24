import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SpaceMedia } from "./SpaceMedia";

const mocks = vi.hoisted(() => ({ restoreSpace: vi.fn() }));
vi.mock("@/lib/open-dating/auth", () => mocks);
vi.mock("@/lib/cherishly/api", () => ({ squareOrFail: vi.fn() }));

const image = (link: string, alt: string) => ({
  image: { ref: { $link: link } },
  kind: "photo",
  alt,
});

function serve(images: unknown[], videos: unknown[] = []) {
  const record = { images, videos };
  mocks.restoreSpace.mockResolvedValue({
    did: "did:plc:x",
    reader: async () => ({
      getRecord: async () => record,
      getBlob: async () => new Blob(["x"], { type: "image/png" }),
    }),
  });
}

describe("SpaceMedia", () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => "blob:picture");
    URL.revokeObjectURL = vi.fn();
  });

  it("leaves out the first picture when the portrait already shows it", async () => {
    serve([image("a", "Main"), image("b", "Second")]);
    render(<SpaceMedia did="did:plc:x" mainShown />);
    expect(await screen.findByAltText("Second")).toBeTruthy();
    expect(screen.queryByAltText("Main")).toBeNull();
  });

  it("shows every picture when the profile shows no main picture", async () => {
    serve([image("a", "Main"), image("b", "Second")]);
    render(<SpaceMedia did="did:plc:x" />);
    expect(await screen.findByAltText("Second")).toBeTruthy();
    expect(screen.getByAltText("Main")).toBeTruthy();
  });

  it("shows no Gallery section when the main picture is the only thing in it", async () => {
    serve([image("a", "Main")]);
    const { container } = render(<SpaceMedia did="did:plc:x" mainShown />);
    await waitFor(() => expect(mocks.restoreSpace).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.textContent).toBe("");
  });

  it("still shows a video when the main picture is the only picture", async () => {
    serve(
      [image("a", "Main")],
      [{ video: { ref: { $link: "v" } }, poster: { ref: { $link: "p" } }, alt: "Clip" }],
    );
    render(<SpaceMedia did="did:plc:x" mainShown />);
    expect(await screen.findByLabelText("Clip")).toBeTruthy();
    expect(screen.queryByAltText("Main")).toBeNull();
    expect(screen.getByRole("heading", { name: "Gallery" })).toBeTruthy();
  });
});
