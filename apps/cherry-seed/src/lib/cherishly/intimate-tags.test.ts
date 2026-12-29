import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  vi.useFakeTimers();
  vi.resetModules();
  invoke.mockReset();
  tags = await import("./intimate-tags");
});

afterEach(() => vi.useRealTimers());

describe("an open page, which reads the board every five seconds", () => {
  const SHOWN = {
    ...SETTINGS,
    settings: { tags: ["dominant"], show: true, visibility: "matches", appIds: ["cherishly"] },
  };
  const askedAbout = () =>
    invoke.mock.calls
      .filter(([, o]) => o.body.operation === "intimate-view")
      .map(([, o]) => o.body.personIds as string[]);
  const board = (people: string[], likes: { id: string; status: string }[] = []) =>
    ({
      households: people.map((id) => ({ id: `hh_${id}`, people: [{ id, name: id }] })),
      likes: likes.map((like) => ({
        ...like,
        from_household_id: "hh_p_sam",
        to_household_id: "hh_p_alex",
      })),
    }) as unknown as State;
  const answers = (views: unknown) =>
    invoke.mockImplementation((_name, o) =>
      Promise.resolve({
        data: o.body.operation === "intimate-view" ? views : SHOWN,
        error: null,
      }),
    );

  it("asks once in five minutes, and about somebody new alone", async () => {
    answers({ ok: true, tagsByPerson: {} });
    for (let i = 0; i < 12; i++) {
      await tags.withIntimateTags(board(["p_sam", "p_alex"]), "p_sam");
      vi.advanceTimersByTime(5_000);
    }
    expect([asked().length, askedAbout()]).toEqual([1, [["p_alex"]]]);
    await tags.withIntimateTags(board(["p_sam", "p_alex", "p_kim"]), "p_sam");
    expect([asked().length, askedAbout()]).toEqual([1, [["p_alex"], ["p_kim"]]]);
    vi.advanceTimersByTime(5 * 60_000);
    await tags.withIntimateTags(board(["p_sam", "p_alex"]), "p_sam");
    expect([asked().length, askedAbout().length]).toEqual([2, 3]);
  });

  it("asks at once after a new match and after a save", async () => {
    answers({ ok: true, tagsByPerson: {} });
    await tags.withIntimateTags(
      board(["p_sam", "p_alex"], [{ id: "k", status: "waiting" }]),
      "p_sam",
    );
    const matched = board(["p_sam", "p_alex"], [{ id: "k", status: "matched" }]);
    await tags.withIntimateTags(matched, "p_sam");
    expect(askedAbout()).toHaveLength(2);
    await tags.saveIntimateTags({ tags: [], show: false, visibility: "nobody", appIds: [] });
    await tags.withIntimateTags(matched, "p_sam");
    expect(askedAbout()).toHaveLength(3);
  });

  it("asks anew after signing out", async () => {
    answers({ ok: true, tagsByPerson: {} });
    await tags.withIntimateTags(board(["p_sam", "p_alex"]), "p_sam");
    tags.forgetIntimateTags();
    await tags.withIntimateTags(board(["p_sam", "p_alex"]), "p_sam");
    expect([asked().length, askedAbout().length]).toEqual([2, 2]);
  });

  it("asks again half a minute after nobody answered", async () => {
    answers({ ok: false });
    await tags.withIntimateTags(board(["p_sam", "p_alex"]), "p_sam");
    vi.advanceTimersByTime(20_000);
    await tags.withIntimateTags(board(["p_sam", "p_alex"]), "p_sam");
    expect(askedAbout()).toHaveLength(1);
    vi.advanceTimersByTime(11_000);
    await tags.withIntimateTags(board(["p_sam", "p_alex"]), "p_sam");
    expect(askedAbout()).toHaveLength(2);
  });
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
    expect(asked()).toHaveLength(4);
  });

  it("are asked for again after any other failure, but not at once", async () => {
    invoke.mockResolvedValue({ data: null, error: new Error("offline") });
    await tags.withIntimateTags(state, "p_sam");
    await tags.withIntimateTags(state, "p_sam");
    expect(asked()).toHaveLength(1);
    vi.advanceTimersByTime(31_000);
    await tags.withIntimateTags(state, "p_sam");
    expect(asked()).toHaveLength(2);
  });
});
