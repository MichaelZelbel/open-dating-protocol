import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProfileHomeSettings } from "./ProfileHomeSettings";

const mocks = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/open-dating/homes", () => ({ readProfileHomes: mocks.read, saveBackup: mocks.save }));
vi.mock("@/lib/open-dating/backup", () => ({ downloadSpaceBackup: vi.fn() }));
vi.mock("@/lib/open-dating/recovery", () => ({ downloadManagedRecovery: vi.fn() }));

const main = { id: "main", name: "Cherishly's own home" };
const spare = { id: "spare", name: "An independent public home" };
const other = { id: "other", name: "Another independent home" };
const homes = (over = {}) => ({ managed: true, primary: main, options: [spare],
  backup: { enabled: true, home: spare, active: false, lastCopiedAt: null }, ...over });

beforeEach(() => vi.resetAllMocks());

describe("Where your profile is kept", () => {
  it("shows the main and backup place in plain words and uses no protocol terms", async () => {
    mocks.read.mockResolvedValue({ ok: true, homes: homes() });
    const { container } = render(<ProfileHomeSettings />);
    expect(await screen.findByText("Where your profile is kept")).toBeVisible();
    expect(screen.getByText("Cherishly's own home")).toBeVisible();
    expect(container.textContent).not.toMatch(/PDS|DID|Space|AT Protocol|Open Dating/);
    expect(screen.getByRole("button", { name: "Download my profile and media" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Download my account recovery file" })).toBeVisible();
  });

  it("stops the backup with a plain warning, and starts it again", async () => {
    mocks.read.mockResolvedValue({ ok: true, homes: homes() });
    mocks.save.mockResolvedValueOnce({ ok: true, homes: homes({ backup: { enabled: false, home: null, active: false, lastCopiedAt: null } }) })
      .mockResolvedValueOnce({ ok: true, homes: homes() });
    render(<ProfileHomeSettings />);
    fireEvent.click(await screen.findByRole("switch", { name: /Keep a backup copy/ }));
    expect(await screen.findByText("If the main place is ever lost, your profile is lost with it.")).toBeVisible();
    expect(mocks.save).toHaveBeenCalledWith({ enabled: false });
    fireEvent.click(screen.getByRole("switch", { name: /Keep a backup copy/ }));
    await screen.findByText(/is being set up/);
    expect(mocks.save).toHaveBeenLastCalledWith({ enabled: true });
  });

  it("offers another backup place only when the list has one", async () => {
    mocks.read.mockResolvedValue({ ok: true, homes: homes({ options: [spare, other] }) });
    mocks.save.mockResolvedValue({ ok: true, homes: homes({ options: [spare, other], backup: { enabled: true, home: other, active: false, lastCopiedAt: null } }) });
    render(<ProfileHomeSettings />);
    fireEvent.change(await screen.findByLabelText(/Keep the backup at/), { target: { value: "other" } });
    await screen.findByText(/at Another independent home is being set up/);
    expect(mocks.save).toHaveBeenCalledWith({ backupHome: "other" });
  });

  it("shows when the second copy was last made", async () => {
    mocks.read.mockResolvedValue({ ok: true, homes: homes({ backup: { enabled: true, home: spare, active: true, lastCopiedAt: "2026-11-18T12:30:00.000Z" } }) });
    render(<ProfileHomeSettings />);
    expect(await screen.findByText(/A second copy is kept at An independent public home\. Last copied: /)).toBeVisible();
  });

  it("shows nothing before a profile exists", async () => {
    mocks.read.mockResolvedValue({ ok: true, homes: homes({ managed: false }) });
    const { container } = render(<ProfileHomeSettings />);
    await Promise.resolve();
    expect(container).toBeEmptyDOMElement();
  });
});
