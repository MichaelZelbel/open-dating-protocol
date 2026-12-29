import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listConversations = vi.fn();
const listEarlierChats = vi.fn();
const bringInMyChats = vi.fn();
// how the look at the member's own account stands, and a way to change it
const look = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const none = { reading: false, end: null, times: 0 };
  const store = {
    now: none as { reading: unknown; end: unknown; times: number },
    tell: (next: object) => {
      store.now = { ...store.now, ...next };
      listeners.forEach((l) => l());
    },
    forget: () => {
      store.now = none;
    },
    on: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return store;
});
vi.mock("@/lib/cherishly/api", () => ({
  listConversations: () => listConversations(),
  listEarlierChats: () => listEarlierChats(),
}));
vi.mock("@/lib/open-dating/chat-import", () => ({
  bringInMyChats: () => bringInMyChats(),
  useChatLook: () => useSyncExternalStore(look.on, () => look.now),
}));
vi.mock("@/config/settings", () => ({ appName: () => "Cherishly" }));
const demo = vi.hoisted(() => ({
  me: { person_id: "me" } as { person_id: string; reading?: true },
  now: new Date("2026-12-07T12:00:00Z"),
}));
vi.mock("@/state/demo", () => ({ useDemo: () => demo, useRequireSignIn: () => true }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    params,
  }: {
    children: React.ReactNode;
    params?: { conversationId: string };
  }) => <a href={params ? `/chats/${params.conversationId}` : "/"}>{children}</a>,
  createFileRoute: () => () => ({ useSearch: () => ({}) }),
  useNavigate: () => () => undefined,
}));
import { Chats } from "./index";

const open = {
  id: "cv_1",
  created_at: "2026-12-01T10:00:00Z",
  unread: 0,
  other: { id: "h2", display_name: "Sam" },
  last_message: { mine: true, text: "See you on Friday!", at: "2026-12-07T10:24:00Z" },
};
const earlier = (id: string, at: string, more: object = {}) => ({
  id,
  read_only: true,
  app: "Harbor",
  created_at: at,
  last_message: { id: `${id}x`, mine: false, via: "person", text: `last of ${id}`, at },
  ...more,
});

describe("the list of chats", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    look.forget();
    demo.me = { person_id: "me" };
  });

  it("has the chats to read below the open ones, without a name, told apart by their dates", async () => {
    listConversations.mockResolvedValue({ ok: true, conversations: [open] });
    listEarlierChats.mockResolvedValue({
      ok: true,
      chats: [
        earlier("old_1", "2026-11-13T10:00:00Z", { note: "from the book club" }),
        earlier("old_2", "2024-10-02T10:00:00Z", {
          last_message: { mine: true, via: "person", text: "Bye!", at: "2024-10-02T10:00:00Z" },
        }),
      ],
    });
    render(<Chats />);
    const title = await screen.findByRole("heading", { name: "Earlier chats, only to read" });
    const links = screen.getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/chats/cv_1",
      "/chats/old_1",
      "/chats/old_2",
    ]);
    expect(links[0]!.compareDocumentPosition(title)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(links[1]!.textContent).toContain("Someone from Harbor");
    expect(links[1]!.textContent).toContain("Your note: from the book club");
    expect(links[1]!.textContent).toContain("last of old_1");
    expect(links[2]!.textContent).toContain("You: Bye!");
    // an old one says its year
    expect(links[1]!.querySelector("time")!.textContent).not.toContain("2026");
    expect(links[2]!.querySelector("time")!.textContent).toContain("2024");
    expect(document.querySelector("section img")).toBeNull();
    expect(bringInMyChats).toHaveBeenCalled();
  });

  const LOST = { ok: false, code: "network", error: "No connection." };

  it("keeps the chats on screen when a later look fails, and says so", async () => {
    vi.useFakeTimers();
    try {
      listEarlierChats.mockResolvedValue({ ok: true, chats: [] });
      listConversations.mockResolvedValueOnce({ ok: true, conversations: [open] });
      listConversations.mockResolvedValue(LOST);
      render(<Chats />);
      const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      await wait(0);
      expect(screen.getByText("Sam")).toBeTruthy();
      await wait(8000);
      expect(screen.getByText("Sam")).toBeTruthy();
      expect(screen.getByRole("alert").textContent).toBe(
        "Could not look for new messages. Check your connection.",
      );
      listConversations.mockResolvedValue({ ok: true, conversations: [open] });
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await wait(0);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByText("Sam")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not say that there are no chats when the very first look fails", async () => {
    listEarlierChats.mockResolvedValue(LOST);
    listConversations.mockResolvedValueOnce(LOST);
    render(<Chats />);
    expect(await screen.findByRole("heading", { name: "Could not reach Cherishly." })).toBeTruthy();
    expect(screen.queryByText("No chats yet.")).toBeNull();
    listConversations.mockResolvedValue({ ok: true, conversations: [open] });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Sam")).toBeTruthy();
  });

  it("does not say that there are no chats when there are some to read", async () => {
    listConversations.mockResolvedValue({ ok: true, conversations: [] });
    listEarlierChats.mockResolvedValue({
      ok: true,
      chats: [earlier("old_1", "2026-11-13T10:00:00Z")],
    });
    render(<Chats />);
    await screen.findByText("Someone from Harbor");
    expect(screen.queryByText("No chats yet.")).toBeNull();
  });

  it("is as it was for everybody else, and where the database has none of them yet", async () => {
    listConversations.mockResolvedValue({ ok: true, conversations: [] });
    listEarlierChats.mockResolvedValue({ ok: false, error: "no such function", code: "x" });
    render(<Chats />);
    await waitFor(() => expect(screen.getByText("No chats yet.")).toBeTruthy());
    expect(screen.queryByText("Earlier chats, only to read")).toBeNull();
    expect(document.body.textContent).not.toContain("no such function");
  });

  it("says that it looks for earlier chats, and shows them as soon as they were read", async () => {
    listConversations.mockResolvedValue({ ok: true, conversations: [] });
    listEarlierChats.mockResolvedValue({ ok: true, chats: [] });
    look.tell({ reading: "asked" });
    render(<Chats />);
    await waitFor(() => expect(listEarlierChats).toHaveBeenCalled());
    await act(async () => {});
    // nobody knows yet whether there is anything to look for
    expect(screen.getByText(/^Opening your chats/)).toBeTruthy();
    act(() => look.tell({ reading: "account" }));
    expect(screen.getByText(/^Looking for your chats from other dating apps/)).toBeTruthy();
    expect(screen.queryByText("No chats yet.")).toBeNull();

    // the chats are known, the messages still come: the list is asked again now, not in 8 seconds
    listConversations.mockResolvedValue({ ok: true, conversations: [open] });
    listEarlierChats.mockResolvedValue({
      ok: true,
      chats: [earlier("old_1", "2026-11-13T10:00:00Z")],
    });
    act(() => look.tell({ end: "read", times: 1 }));
    await screen.findByText("Someone from Harbor");
    expect(screen.getByText("Sam")).toBeTruthy();
    expect(screen.getByText(/^Looking for more chats from other dating apps/)).toBeTruthy();
    act(() => look.tell({ reading: false, times: 2 }));
    expect(screen.queryByText(/^Looking for/)).toBeNull();
    await waitFor(() => expect(listConversations).toHaveBeenCalledTimes(3));
  });

  it("says that there are none when none were found, and nothing else for an account kept here", async () => {
    listConversations.mockResolvedValue({ ok: true, conversations: [] });
    listEarlierChats.mockResolvedValue({ ok: true, chats: [] });
    look.tell({ reading: "account" });
    const { unmount } = render(<Chats />);
    await screen.findByText(/^Looking for your chats/);
    act(() => look.tell({ reading: false, end: "read", times: 1 }));
    await screen.findByText("No chats yet.");
    unmount();
    look.forget();
    look.tell({ reading: "asked" });
    render(<Chats />);
    await act(async () => {});
    act(() => look.tell({ reading: false, end: "shut", times: 1 }));
    await screen.findByText("No chats yet.");
  });

  it("says why the profile is still hidden while its account cannot be reached", async () => {
    demo.me = { person_id: "me", reading: true };
    listConversations.mockResolvedValue({ ok: true, conversations: [] });
    listEarlierChats.mockResolvedValue({ ok: true, chats: [] });
    look.tell({ end: "away", times: 1 });
    render(<Chats />);
    await screen.findByText(/^We cannot reach your dating account right now/);
    // the next try does not make the sentence come and go
    for (const reading of ["asked", "account"]) {
      act(() => look.tell({ reading }));
      expect(screen.getByText(/^We cannot reach your dating account right now/)).toBeTruthy();
    }
    expect(screen.queryByText("No chats yet.")).toBeNull();
  });
});
