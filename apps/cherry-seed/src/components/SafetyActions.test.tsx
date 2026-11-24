import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SafetyActions } from "./SafetyActions";

const reportHousehold = vi.fn();
vi.mock("@/lib/cherishly/api", () => ({
  blockHousehold: vi.fn(),
  reportHousehold: (i: unknown) => reportHousehold(i),
}));
vi.mock("@/state/demo", () => ({ useDemo: () => ({ reload: vi.fn(), notify: vi.fn() }) }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

function openReport() {
  render(<SafetyActions householdId="hh_x" name="Sam" />);
  fireEvent.click(screen.getByRole("button", { name: "Report" }));
}

describe("the report form", () => {
  beforeEach(() => {
    reportHousehold.mockReset().mockResolvedValue({ ok: true });
  });

  it("sends a selling report with no words", async () => {
    openReport();
    fireEvent.click(screen.getByLabelText("Selling something"));
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    await waitFor(() => expect(reportHousehold).toHaveBeenCalledTimes(1));
    expect(reportHousehold.mock.calls[0]?.[0]).toMatchObject({ kind: "selling", reason: "" });
  });

  it("blocks as well by default, so a selling report goes out with block set", async () => {
    openReport();
    expect((screen.getByLabelText("Also block Sam") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByLabelText("Selling something"));
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    await waitFor(() => expect(reportHousehold).toHaveBeenCalledTimes(1));
    expect(reportHousehold.mock.calls[0]?.[0]).toMatchObject({ kind: "selling", block: true });
  });

  it("asks for words when it is something else", () => {
    openReport();
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    expect(screen.getByRole("alert").textContent).toBe("Say in a few words what happened.");
    expect(reportHousehold).not.toHaveBeenCalled();
  });

  it("sends something else with its words", async () => {
    openReport();
    fireEvent.change(screen.getByLabelText("What happened?"), { target: { value: "Rude." } });
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    await waitFor(() => expect(reportHousehold).toHaveBeenCalledTimes(1));
    expect(reportHousehold.mock.calls[0]?.[0]).toMatchObject({ kind: "other", reason: "Rude." });
  });
});
