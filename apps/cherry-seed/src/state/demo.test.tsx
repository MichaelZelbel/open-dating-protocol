import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastLine } from "@/components/ToastLine";
import { isQuietPath } from "@/extensions/registry";
import { createBrowseState, createDemoState } from "@/protocol/demo-data";
import { madeUpState } from "@/test/made-up-state";
import { DemoProvider, useDemo } from "./demo";

let path = "/";
let onAuth: ((event: string, session?: { user: { id: string } } | null) => void) | null = null;
const loadBrowse = vi.fn(() => new Promise<never>(() => {}));
const finishWizard = vi.fn();
const runAction = vi.fn((_action: unknown): Promise<unknown> => new Promise(() => {}));
// whether the browser holds a login (the session in local storage)
let stored = false;

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => string }) =>
    select({ location: { pathname: path } }),
}));
vi.mock("@/lib/cherishly/api", () => ({
  loadBrowse: () => loadBrowse(),
  finishWizard: (input: unknown) => finishWizard(input),
  invalidateSpaceIndex: vi.fn(),
  pendingInvite: vi.fn(() => Promise.resolve(null)),
  runAction: (action: unknown) => runAction(action),
}));
vi.mock("@/lib/cherishly/client", () => ({
  storedLogin: () => stored,
  db: () => ({
    auth: {
      onAuthStateChange: (
        cb: (event: string, session?: { user: { id: string } } | null) => void,
      ) => {
        onAuth = cb;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
    },
  }),
}));
vi.mock("@/lib/open-dating/bridge", () => ({ syncPortableFromState: vi.fn() }));
// how the look at the member's own account stands, and a way to change it
const look = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const store = {
    now: { reading: false, end: null, times: 0 } as {
      reading: unknown;
      end: unknown;
      times: number;
    },
    tell: (next: object) => {
      store.now = { ...store.now, ...next };
      listeners.forEach((l) => l());
    },
    on: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return store;
});
const chats = vi.hoisted(() => ({ bring: vi.fn(), copy: vi.fn() }));
vi.mock("@/lib/open-dating/chat-import", () => ({
  bringInMyChats: (atOnce?: boolean) => chats.bring(atOnce),
  useChatLook: () => useSyncExternalStore(look.on, () => look.now),
}));
vi.mock("@/lib/open-dating/chat-copies", () => ({
  copyChatsSoon: () => chats.copy(),
  keepChatCopies: () => () => {},
}));

beforeEach(() => {
  vi.useFakeTimers();
  loadBrowse.mockReset();
  loadBrowse.mockImplementation(() => new Promise<never>(() => {}));
  finishWizard.mockReset();
  runAction.mockReset();
  runAction.mockImplementation(() => new Promise(() => {}));
  chats.bring.mockReset();
  chats.copy.mockReset();
  look.now = { reading: false, end: null, times: 0 };
});
afterEach(() => vi.useRealTimers());

describe("the browse behind every page", () => {
  it("loads on an ordinary page", () => {
    path = "/";
    render(<DemoProvider>page</DemoProvider>);
    expect(loadBrowse).toHaveBeenCalledTimes(1);
  });

  it("keeps the Browse read after a profile save when an earlier read finishes later", async () => {
    path = "/profile/new";
    const now = new Date();
    const freshBoard = createBrowseState(now);
    const staleBoard = madeUpState(now);
    const me = { person_id: "p1", name: "Pat", finished: true, household_id: "hh_pat" };
    const read = (state: typeof freshBoard) => ({ ok: true, me, state });
    let finishSave!: (result: unknown) => void;
    let finishStaleRead!: (result: unknown) => void;
    finishWizard.mockReturnValue(
      new Promise((resolve) => {
        finishSave = resolve;
      }),
    );
    loadBrowse.mockResolvedValueOnce(read(freshBoard) as never);
    loadBrowse.mockImplementationOnce(
      (() =>
        new Promise((resolve) => {
          finishStaleRead = resolve;
        })) as never,
    );
    loadBrowse.mockResolvedValueOnce(read(freshBoard) as never);

    const { result } = renderHook(useDemo, { wrapper: DemoProvider });
    await act(async () => {});
    const listing = staleBoard.listings[0]!;
    let saving!: ReturnType<typeof result.current.finish>;
    let stale!: ReturnType<typeof result.current.reload>;
    await act(async () => {
      saving = result.current.finish({ listing });
      window.dispatchEvent(new Event("focus"));
      expect(loadBrowse).toHaveBeenCalledTimes(1);
      stale = result.current.reload();
    });

    await act(async () => {
      finishSave({ ok: true, listing });
      expect(await saving).toMatchObject({ ok: true });
    });
    const fresh = result.current.state;

    await act(async () => {
      finishStaleRead(read(staleBoard));
      await stale;
    });
    expect(result.current.state).toBe(fresh);
    expect(result.current.state?.listings.map(({ id }) => id)).toEqual(
      freshBoard.listings.map(({ id }) => id),
    );
  });
});

describe("when the browse does not load at all", () => {
  async function failed(login: boolean) {
    path = "/browse";
    stored = login;
    loadBrowse.mockImplementationOnce((() =>
      Promise.resolve({ ok: false, error: "network down", code: "network" })) as never);
    render(<DemoProvider>page</DemoProvider>);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    return screen.getByRole("alert").textContent;
  }

  it("tells a signed-out visitor the app did not load, never that their profile did not", async () => {
    const text = await failed(false);
    expect(text).toMatch(/could not load right now\. Reload to try again\./);
    expect(text).not.toMatch(/profile/i);
  });

  it("tells a signed-in member their profile did not finish loading, as before", async () => {
    expect(await failed(true)).toMatch(
      /could not finish loading your profile\. Reload to try again\./,
    );
  });
});

describe("what the browser keeps for one login", () => {
  const KEEP = "cherishly-together-keep";
  beforeEach(() => localStorage.clear());

  it("stays when the same login is seen again, also after the person id changed (an invite was accepted)", async () => {
    path = "/";
    render(<DemoProvider>page</DemoProvider>);
    await act(async () => onAuth?.("SIGNED_IN", { user: { id: "login-1" } }));
    localStorage.setItem(KEEP, "x");
    await act(async () => onAuth?.("TOKEN_REFRESHED", { user: { id: "login-1" } }));
    await act(async () => onAuth?.("USER_UPDATED", { user: { id: "login-1" } }));
    expect(localStorage.getItem(KEEP)).toBe("x");
  });

  it("goes when a different login signs in", async () => {
    path = "/";
    render(<DemoProvider>page</DemoProvider>);
    await act(async () => onAuth?.("SIGNED_IN", { user: { id: "login-1" } }));
    localStorage.setItem(KEEP, "x");
    await act(async () => onAuth?.("SIGNED_IN", { user: { id: "login-2" } }));
    expect(localStorage.getItem(KEEP)).toBeNull();
  });

  it("goes when the login signs out", async () => {
    path = "/";
    render(<DemoProvider>page</DemoProvider>);
    await act(async () => onAuth?.("SIGNED_IN", { user: { id: "login-1" } }));
    localStorage.setItem(KEEP, "x");
    await act(async () => onAuth?.("SIGNED_OUT", null));
    expect(localStorage.getItem(KEEP)).toBeNull();
  });
});

describe("after signing out", () => {
  const Who = () => {
    const { me, state } = useDemo();
    return <p>{me ? `${me.name} with ${state?.listings.length ?? 0} listings` : "nobody"}</p>;
  };
  const person = { person_id: "p1", name: "Anna", finished: true, household_id: null };

  it("the earlier person leaves the screen at once, also when the reload brings nothing", async () => {
    path = "/";
    loadBrowse.mockImplementationOnce((() =>
      Promise.resolve({ ok: true, me: person, state: createBrowseState(new Date()) })) as never);
    render(
      <DemoProvider>
        <Who />
      </DemoProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText(/^Anna with/)).toBeTruthy();
    // the reload after sign-out never answers, as a failing network would
    await act(async () => onAuth?.("SIGNED_OUT", null));
    expect(screen.getByText("nobody")).toBeTruthy();
  });

  it("also on a Together page, where nothing is reloaded", async () => {
    path = "/";
    loadBrowse.mockImplementationOnce((() =>
      Promise.resolve({ ok: true, me: person, state: createBrowseState(new Date()) })) as never);
    const { rerender } = render(
      <DemoProvider>
        <Who />
      </DemoProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText(/^Anna with/)).toBeTruthy();
    path = "/together";
    rerender(
      <DemoProvider>
        <Who />
      </DemoProvider>,
    );
    await act(async () => onAuth?.("SIGNED_OUT", null));
    expect(screen.getByText("nobody")).toBeTruthy();
  });
});

describe("another account signing in without a sign-out first", () => {
  // An email link, the Telegram link or a sign-in in another tab: Supabase says SIGNED_IN only.
  const Who = () => {
    const { me } = useDemo();
    return <p>{me ? me.name : "nobody"}</p>;
  };
  const anna = { person_id: "p1", name: "Anna", finished: true, household_id: null };
  const show = async () => {
    loadBrowse.mockImplementationOnce((() =>
      Promise.resolve({ ok: true, me: anna, state: createBrowseState(new Date()) })) as never);
    const view = render(
      <DemoProvider>
        <Who />
      </DemoProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => onAuth?.("INITIAL_SESSION", { user: { id: "login-1" } }));
    expect(screen.getByText("Anna")).toBeTruthy();
    return view;
  };

  it("takes the earlier person off the screen at once, also when the reload brings nothing", async () => {
    path = "/";
    await show();
    // the reload for the new account never answers, as a failing network would
    await act(async () => onAuth?.("SIGNED_IN", { user: { id: "login-2" } }));
    expect(screen.getByText("nobody")).toBeTruthy();
  });

  it("also on a Together page, where nothing is reloaded", async () => {
    path = "/";
    const { rerender } = await show();
    path = "/together";
    rerender(
      <DemoProvider>
        <Who />
      </DemoProvider>,
    );
    await act(async () => onAuth?.("SIGNED_IN", { user: { id: "login-2" } }));
    expect(screen.getByText("nobody")).toBeTruthy();
  });

  it("keeps the person when it is the same login again (the tab came back into view)", async () => {
    path = "/";
    await show();
    const loads = loadBrowse.mock.calls.length;
    await act(async () => onAuth?.("SIGNED_IN", { user: { id: "login-1" } }));
    await act(async () => onAuth?.("TOKEN_REFRESHED", { user: { id: "login-1" } }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("Anna")).toBeTruthy();
    // no reload for it either: the visible tab is kept in step on its own clock
    expect(loadBrowse.mock.calls.length).toBe(loads);
  });
});

describe("someone whose own dating account was not read yet", () => {
  const Who = () => {
    const { me } = useDemo();
    return <p>{me ? (me.reading ? "hidden" : "shown") : "nobody"}</p>;
  };
  const answer = (reading: boolean) =>
    loadBrowse.mockImplementation((() =>
      Promise.resolve({
        ok: true,
        me: { person_id: "p1", name: "Anna", ...(reading ? { reading: true } : {}) },
        state: createBrowseState(new Date()),
      })) as never);
  const pass = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  it("has it read at once and again until that worked, and is shown right after", async () => {
    path = "/browse";
    answer(true);
    render(
      <DemoProvider>
        <Who />
      </DemoProvider>,
    );
    await pass(0);
    expect(screen.getByText("hidden")).toBeTruthy();
    expect(chats.bring).toHaveBeenCalledWith(true);
    // the home is away: asked again, for as long as it takes
    act(() => look.tell({ end: "away", times: 1 }));
    chats.bring.mockClear();
    await pass(30_000);
    expect(chats.bring.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(chats.bring.mock.calls.every(([atOnce]) => atOnce === true)).toBe(true);
    expect(chats.copy).not.toHaveBeenCalled();

    // read: Browse is loaded now, not with the next look at the clock
    answer(false);
    await act(async () => look.tell({ end: "read", times: 2 }));
    expect(screen.getByText("shown")).toBeTruthy();
    // accounts the server keeps may have to be read because of what came in
    expect(chats.copy).toHaveBeenCalledTimes(1);
    chats.bring.mockClear();
    await pass(30_000);
    expect(chats.bring).not.toHaveBeenCalled();
  });

  it("has it read as soon as the account was connected", async () => {
    path = "/open-dating";
    answer(false);
    let reload: () => Promise<unknown> = async () => {};
    const Page = () => {
      ({ reload } = useDemo());
      return <Who />;
    };
    render(
      <DemoProvider>
        <Page />
      </DemoProvider>,
    );
    await pass(0);
    chats.bring.mockClear();
    answer(true);
    await act(async () => void (await reload()));
    expect(screen.getByText("hidden")).toBeTruthy();
    expect(chats.bring).toHaveBeenCalledWith(true);
  });

  // the open app has no such pages
  it.skipIf(!isQuietPath("/together"))("sends nothing from a Together page", async () => {
    path = "/together";
    answer(true);
    render(
      <DemoProvider>
        <Who />
      </DemoProvider>,
    );
    await pass(30_000);
    expect(chats.bring).not.toHaveBeenCalled();
  });
});

describe("the queue of actions sent to the database", () => {
  const sam = { person_id: "p_sam", name: "Sam", finished: true, household_id: "hh_sam_alex" };
  // Sam's own profile, whatever else the demo data holds: the actions below are Sam's.
  const samState = () => ({
    ...createDemoState(new Date()),
    households: [
      {
        id: "hh_sam_alex",
        kind: "single",
        display_name: "Sam",
        people: [
          {
            id: "p_sam",
            name: "Sam",
            age: 30,
            genders: [],
            boundaries: [],
            interests: [],
            joined: true,
          },
        ],
        about: "",
        picture: "",
        picture_kind: "none",
        verified: false,
        last_active: "2026-01-01T00:00:00.000Z",
      },
    ],
  });
  const Act = () => {
    const { run, me } = useDemo();
    return (
      <button type="button" onClick={() => run({ type: "verifyPerson" })}>
        {me ? `act as ${me.name}` : "loading"}
      </button>
    );
  };
  const show = async () => {
    loadBrowse.mockImplementationOnce((() =>
      Promise.resolve({ ok: true, me: sam, state: samState() })) as never);
    render(
      <DemoProvider>
        <Act />
        <ToastLine />
      </DemoProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => onAuth?.("INITIAL_SESSION", { user: { id: "login-sam" } }));
  };

  it("still reports a failed action when the same login is seen again while it is on its way", async () => {
    path = "/";
    let answer: (value: unknown) => void = () => {};
    runAction.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await show();
    fireEvent.click(screen.getByRole("button", { name: "act as Sam" }));
    // the person switches tabs and comes back: Supabase says SIGNED_IN for the same login
    await act(async () => onAuth?.("SIGNED_IN", { user: { id: "login-sam" } }));
    await act(async () => {
      answer({ ok: false, code: "network", error: "offline" });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(
      screen.getByText("Could not reach the server. Your last change may not have been saved."),
    ).toBeTruthy();
  });

  it("says what the server answered, and takes a refused change back off the screen", async () => {
    path = "/";
    let answer: (value: unknown) => void = () => {};
    runAction.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    loadBrowse.mockImplementationOnce((() =>
      Promise.resolve({ ok: true, me: sam, state: samState() })) as never);
    const { result } = renderHook(useDemo, { wrapper: DemoProvider });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const verified = () => result.current.state!.households[0]!.people[0]!.verified;
    const told = vi.fn();
    await act(async () => {
      const r = result.current.run({ type: "verifyPerson" });
      if (r.ok) void r.answer.then(told);
      await vi.advanceTimersByTimeAsync(0);
    });
    // on the screen at once, but nobody is told that it is saved yet
    expect(verified()).toBe(true);
    expect(told).not.toHaveBeenCalled();
    // no connection: the read that follows does not come back either
    loadBrowse.mockImplementation(() => new Promise<never>(() => {}));
    await act(async () => {
      answer({ ok: false, code: "network", error: "offline" });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(told).toHaveBeenCalledWith(expect.objectContaining({ ok: false, code: "network" }));
    expect(verified()).toBeFalsy();
  });

  it("drops a read that began before an action and comes back after it", async () => {
    path = "/";
    await show();
    let staleRead: (value: unknown) => void = () => {};
    loadBrowse.mockImplementationOnce(
      (() => new Promise((resolve) => (staleRead = resolve))) as never,
    );
    await act(async () => void window.dispatchEvent(new Event("focus")));
    runAction.mockResolvedValueOnce({ ok: true });
    const after = { ...sam, name: "Sam after" };
    loadBrowse.mockImplementationOnce((() =>
      Promise.resolve({ ok: true, me: after, state: samState() })) as never);
    fireEvent.click(screen.getByRole("button", { name: "act as Sam" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole("button", { name: "act as Sam after" })).toBeTruthy();
    await act(async () => staleRead({ ok: true, me: sam, state: samState() }));
    expect(screen.getByRole("button", { name: "act as Sam after" })).toBeTruthy();
  });

  it("says nothing of the earlier account's action once another account signed in", async () => {
    path = "/";
    let answer: (value: unknown) => void = () => {};
    runAction.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await show();
    fireEvent.click(screen.getByRole("button", { name: "act as Sam" }));
    await act(async () => onAuth?.("SIGNED_IN", { user: { id: "login-other" } }));
    await act(async () => {
      answer({ ok: false, code: "network", error: "offline" });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByText(/Could not reach the server/)).toBeNull();
  });

  it("never sends an action that waited in the queue once another account signed in", async () => {
    path = "/";
    let answer: (value: unknown) => void = () => {};
    runAction.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    runAction.mockImplementation(() => Promise.resolve({ ok: true }));
    await show();
    // two actions of Sam's: the second waits behind the first
    fireEvent.click(screen.getByRole("button", { name: "act as Sam" }));
    fireEvent.click(screen.getByRole("button", { name: "act as Sam" }));
    await act(async () => {});
    expect(runAction).toHaveBeenCalledTimes(1);
    // another account takes this browser over before the first answer comes back
    await act(async () => onAuth?.("SIGNED_IN", { user: { id: "login-other" } }));
    await act(async () => {
      answer({ ok: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(runAction).toHaveBeenCalledTimes(1);
  });

  it("goes on after an action that throws, and says the change may not be saved", async () => {
    path = "/";
    runAction.mockImplementationOnce(() => Promise.reject(new Error("boom")));
    runAction.mockImplementationOnce(() => Promise.resolve({ ok: true }));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await show();
    // the reloads after each action answer, so the queue is not held up by them
    loadBrowse.mockImplementation((() =>
      Promise.resolve({ ok: true, me: sam, state: samState() })) as never);
    fireEvent.click(screen.getByRole("button", { name: "act as Sam" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(
      screen.getByText("Something went wrong. Your last change may not have been saved."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "act as Sam" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(runAction).toHaveBeenCalledTimes(2);
    quiet.mockRestore();
  });
});
