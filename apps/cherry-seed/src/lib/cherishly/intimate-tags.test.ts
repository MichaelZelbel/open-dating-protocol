import { beforeEach, describe, expect, it, vi } from "vitest";
import type { State } from "@/protocol/types";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("./client", () => ({ db: () => ({ functions: { invoke } }) }));
vi.mock("@/lib/open-dating/app-id", () => ({ fetchAppId: async () => "cherishly" }));

const NONE = {
  ok: false,
  code: "own_account",
  error: "Intimate tags cannot be changed for a dating account of your own yet.",
};
const SETTINGS = {
  ok: true,
  settings: { tags: [], show: false, visibility: "nobody", appIds: [] },
  apps: [{ id: "cherishly", name: "Cherishly" }],
};
const asked = () => invoke.mock.calls.filter(([, o]) => o.body.operation === "intimate-settings");
let tags: typeof import("./intimate-tags");
const state = {
  households: ["p_sam", "p_alex"].map((id) => ({ id: `hh_${id}`, people: [{ id, name: id }] })),
} as unknown as State;

beforeEach(async () => {
  vi.resetModules();
  invoke.mockReset();
  tags = await import("./intimate-tags");
});

describe("the intimate tags of a member with a dating account of their own", () => {
  it("are asked for once, not with every page", async () => {
    invoke.mockResolvedValue({ data: NONE, error: null });
    for (let i = 0; i < 3; i++) expect(await tags.withIntimateTags(state, "p_sam")).toBe(state);
    expect(asked()).toHaveLength(1);
    // someone else on this browser
    await tags.withIntimateTags(state, "p_alex");
    expect(asked()).toHaveLength(2);
  });

  it("say why there are none when the member opens them, and are asked for again once there are", async () => {
    invoke.mockResolvedValue({ data: NONE, error: null });
    await tags.withIntimateTags(state, "p_sam");
    expect(await tags.myIntimateTags()).toEqual(NONE);
    invoke.mockResolvedValue({ data: SETTINGS, error: null });
    expect((await tags.myIntimateTags()).ok).toBe(true);
    await tags.withIntimateTags(state, "p_sam");
    await tags.withIntimateTags(state, "p_sam");
    expect(asked()).toHaveLength(5);
  });

  it("are asked for again after any other failure", async () => {
    invoke.mockResolvedValue({ data: null, error: new Error("offline") });
    await tags.withIntimateTags(state, "p_sam");
    await tags.withIntimateTags(state, "p_sam");
    expect(asked()).toHaveLength(2);
  });
});
