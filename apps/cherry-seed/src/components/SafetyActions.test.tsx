import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SafetyActions } from "./SafetyActions";

const reportHousehold = vi.fn();
const blockHousehold = vi.fn();
const navigate = vi.fn();
vi.mock("@/lib/cherishly/api", () => ({
  blockHousehold: (i: unknown) => blockHousehold(i),
  reportHousehold: (i: unknown) => reportHousehold(i),
}));
vi.mock("@/state/demo", () => ({ useDemo: () => ({ reload: vi.fn(), notify: vi.fn() }) }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));

function openReport() {
  render(<SafetyActions householdId="hh_x" name="Sam" />);
  fireEvent.click(screen.getByRole("button", { name: "Report" }));
}

const SIX = [
  "Harassment or unwanted sexual messages",
  "Hate or slurs",
  "A fake profile or a scam",
  "Someone who may be under 18",
  "Selling something",
  "Something else",
];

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

  it("offers the six reasons as one radio group under one legend", () => {
    openReport();
    const group = screen.getByRole("group", { name: "Why are you reporting?" });
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => r.closest("label")?.textContent)).toEqual(SIX);
    for (const r of radios) expect(group.contains(r)).toBe(true);
    expect(radios.some((r) => (r as HTMLInputElement).checked)).toBe(false);
  });

  it("asks for a reason before sending", () => {
    openReport();
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    expect(screen.getByRole("alert").textContent).toBe("Choose why you are reporting.");
    expect(reportHousehold).not.toHaveBeenCalled();
  });

  it.each([
    ["Harassment or unwanted sexual messages", "harassment"],
    ["Hate or slurs", "hate"],
    ["A fake profile or a scam", "fake"],
    ["Someone who may be under 18", "underage"],
  ])("sends %s with no words", async (label, kind) => {
    openReport();
    fireEvent.click(screen.getByLabelText(label));
    expect(screen.getByLabelText("Anything to add? (optional)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    await waitFor(() => expect(reportHousehold).toHaveBeenCalledTimes(1));
    expect(reportHousehold.mock.calls[0]?.[0]).toMatchObject({ kind, reason: "" });
  });

  it("asks for words when it is something else", () => {
    openReport();
    fireEvent.click(screen.getByLabelText("Something else"));
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    expect(screen.getByRole("alert").textContent).toBe("Say in a few words what happened.");
    expect(reportHousehold).not.toHaveBeenCalled();
  });

  it("sends something else with its words", async () => {
    openReport();
    fireEvent.click(screen.getByLabelText("Something else"));
    fireEvent.change(screen.getByLabelText("What happened?"), { target: { value: "Rude." } });
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    await waitFor(() => expect(reportHousehold).toHaveBeenCalledTimes(1));
    expect(reportHousehold.mock.calls[0]?.[0]).toMatchObject({ kind: "other", reason: "Rude." });
  });
});

describe("where a block leaves the person", () => {
  beforeEach(() => {
    navigate.mockReset();
    blockHousehold.mockReset().mockResolvedValue({ ok: true });
    reportHousehold.mockReset().mockResolvedValue({ ok: true });
  });

  it("goes to Browse from a profile", async () => {
    render(<SafetyActions householdId="hh_x" name="Sam" />);
    fireEvent.click(screen.getByRole("button", { name: "Block" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, block" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: "/browse" }));
  });

  it("goes to the chats from a chat", async () => {
    render(<SafetyActions householdId="hh_x" name="Sam" conversationId="cv_1" />);
    fireEvent.click(screen.getByRole("button", { name: "Block" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, block" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: "/chats" }));
  });

  it("stays where it is when asked to, after a block or a report with a block", async () => {
    render(<SafetyActions householdId="hh_x" name="Sam" afterBlock="stay" />);
    fireEvent.click(screen.getByRole("button", { name: "Block" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, block" }));
    await waitFor(() => expect(blockHousehold).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole("button", { name: "Report" }));
    fireEvent.click(screen.getByLabelText("Hate or slurs"));
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    await waitFor(() => expect(reportHousehold).toHaveBeenCalledTimes(1));
    expect(reportHousehold.mock.calls[0]?.[0]).toMatchObject({ kind: "hate", block: true });
    await screen.findByRole("button", { name: "Report" });
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("where focus goes", () => {
  it("block: to the question, and back to Block when the person says no", () => {
    render(<SafetyActions householdId="hh_x" name="Sam" />);
    const block = screen.getByRole("button", { name: "Block" });
    block.focus();
    fireEvent.click(block);
    expect(document.activeElement?.textContent).toMatch(/^Block Sam\?/);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Block" }));
  });

  it("report: to the first question of the form, and back to Report on Cancel", () => {
    render(<SafetyActions householdId="hh_x" name="Sam" />);
    const report = screen.getByRole("button", { name: "Report" });
    report.focus();
    fireEvent.click(report);
    expect(document.activeElement?.textContent).toBe("Why are you reporting?");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Report" }));
  });
});
