import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IntimateTagsEditor } from "./IntimateTagsEditor";

const requests = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/cherishly/api", () => ({
  myIntimateTags: requests.load,
  saveIntimateTags: requests.save,
}));

const appId = vi.hoisted(() => ({ current: "cherishly" }));
vi.mock("@/lib/open-dating/app-id", () => ({ fetchAppId: () => Promise.resolve(appId.current) }));

const cherishly = { id: "cherishly", name: "Cherishly" };
const connected = { id: "other-app", name: "Other Dating" };
const privateSettings = { tags: ["dominant"], show: true, visibility: "nobody", appIds: [] };

beforeEach(() => {
  vi.resetAllMocks();
  appId.current = "cherishly";
});

function openTags() {
  const details = screen.getByText("Your intimate tags (optional)").closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
}

describe("intimate tag audience and apps", () => {
  it("starts hidden and saves a connected app only after it is explicitly chosen", async () => {
    requests.load.mockResolvedValue({
      ok: true,
      settings: privateSettings,
      apps: [cherishly, connected],
    });
    const wanted = {
      ...privateSettings,
      visibility: "matches",
      appIds: [cherishly.id, connected.id],
    };
    requests.save.mockResolvedValue({ ok: true, settings: wanted, apps: [cherishly, connected] });
    const onSaved = vi.fn();
    render(<IntimateTagsEditor onSaved={onSaved} />);
    expect(requests.load).not.toHaveBeenCalled();
    openTags();

    const audience = await screen.findByRole("combobox", { name: "Who can see mine?" });
    expect(audience).toHaveValue("nobody");
    expect(screen.queryByRole("checkbox", { name: connected.name })).not.toBeInTheDocument();
    fireEvent.change(audience, { target: { value: "matches" } });

    expect(screen.getByRole("checkbox", { name: cherishly.name })).toBeChecked();
    const partner = screen.getByRole("checkbox", { name: connected.name });
    expect(partner).not.toBeChecked();
    fireEvent.click(partner);
    fireEvent.click(screen.getByRole("button", { name: "Save intimate settings" }));
    expect(await screen.findByText("Intimate settings saved.")).toBeVisible();
    expect(requests.save).toHaveBeenCalledWith(wanted);
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("updates stale app choices without discarding edits and keeps reciprocal sharing on Cherishly", async () => {
    const existing = {
      ...privateSettings,
      visibility: "matches",
      appIds: [cherishly.id, connected.id],
    };
    requests.load
      .mockResolvedValueOnce({ ok: true, settings: existing, apps: [cherishly, connected] })
      .mockResolvedValueOnce({
        ok: true,
        settings: { ...existing, appIds: [cherishly.id] },
        apps: [cherishly],
      });
    requests.save
      .mockResolvedValueOnce({ ok: false, code: "bad_tags", error: "Choose approved apps." })
      .mockResolvedValueOnce({
        ok: true,
        settings: {
          ...privateSettings,
          show: false,
          visibility: "reciprocal",
          appIds: [cherishly.id],
        },
        apps: [cherishly],
      });
    render(<IntimateTagsEditor onSaved={vi.fn()} />);
    openTags();

    const audience = await screen.findByRole("combobox", { name: "Who can see mine?" });
    const save = screen.getByRole("button", { name: "Save intimate settings" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Show intimate tags on other profiles" }));
    fireEvent.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose approved apps.");
    expect(screen.queryByRole("checkbox", { name: connected.name })).not.toBeInTheDocument();
    fireEvent.change(audience, { target: { value: "reciprocal" } });
    fireEvent.click(save);
    expect(await screen.findByText("Intimate settings saved.")).toBeVisible();
    expect(requests.save).toHaveBeenLastCalledWith({
      ...privateSettings,
      show: false,
      visibility: "reciprocal",
      appIds: [cherishly.id],
    });
  });

  it("keeps the configured app id, never \"cherishly\", when sharing with the site's own members", async () => {
    appId.current = "city-walks";
    const own = { id: "city-walks", name: "City Walks" };
    requests.load.mockResolvedValue({ ok: true, settings: privateSettings, apps: [own] });
    const wanted = { ...privateSettings, visibility: "reciprocal", appIds: [own.id] };
    requests.save.mockResolvedValue({ ok: true, settings: wanted, apps: [own] });
    render(<IntimateTagsEditor onSaved={vi.fn()} />);
    openTags();
    const audience = await screen.findByRole("combobox", { name: "Who can see mine?" });
    fireEvent.change(audience, { target: { value: "reciprocal" } });
    fireEvent.click(screen.getByRole("button", { name: "Save intimate settings" }));
    expect(await screen.findByText("Intimate settings saved.")).toBeVisible();
    expect(requests.save).toHaveBeenCalledWith(wanted);
  });
});
