import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LeaveOrDelete } from "./LeaveOrDelete";

vi.mock("@/lib/cherishly/api", async (original) => ({
  ...(await original<typeof import("@/lib/cherishly/api")>()),
  lookAtLeaving: async () => ({ ok: false, error: "The home did not answer. Try again." }),
}));

const props = { householdId: "h", busy: false, end: vi.fn() };

describe("leaving and deleting: the keyboard keeps its place", () => {
  it("goes to the question, and back to the button when the member stays", async () => {
    render(<LeaveOrDelete {...props} alone hasProfile />);
    fireEvent.click(screen.getByRole("button", { name: "Delete everything" }));
    const back = await screen.findByRole("button", { name: "Back" });
    expect(document.activeElement?.contains(back)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    fireEvent.click(back);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Delete everything" }),
      ),
    );
  });

  it("does the same for an account without a profile", async () => {
    render(<LeaveOrDelete {...props} alone={false} hasProfile={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    expect(document.activeElement).toBe(
      screen.getByRole("group", { name: "Delete your account?" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete account" })),
    );
  });
});
