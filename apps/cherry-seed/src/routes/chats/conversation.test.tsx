import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationView, MessageView } from "@/protocol/types";

const server: MessageView[] = [];
const readMessages = vi.fn();
const sendMessage = vi.fn();
const markRead = vi.fn();
const readEarlierChat = vi.fn();
const noteEarlierChat = vi.fn();
const navigate = vi.fn();
const params = vi.hoisted(() => ({ conversationId: "c1" }));
const personId = vi.hoisted(() => ({ value: "me" }));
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
  readMessages: (...a: unknown[]) => readMessages(...a),
  sendMessage: (...a: unknown[]) => sendMessage(...a),
  markRead: (...a: unknown[]) => markRead(...a),
  readEarlierChat: (...a: unknown[]) => readEarlierChat(...a),
  noteEarlierChat: (...a: unknown[]) => noteEarlierChat(...a),
}));
vi.mock("@/lib/open-dating/chat-import", () => ({
  bringInMyChats: () => {},
  useChatLook: () => useSyncExternalStore(look.on, () => look.now),
}));
vi.mock("@/config/settings", () => ({ appName: () => "Cherishly" }));
vi.mock("@/state/demo", () => ({
  useDemo: () => ({
    me: { person_id: personId.value },
    now: new Date("2026-12-07T12:00:00Z"),
    notify: () => {},
  }),
  useRequireSignIn: () => true,
}));
vi.mock("@/components/SafetyActions", () => ({
  SafetyActions: () => <button type="button">Block</button>,
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
  createFileRoute: () => () => ({ useParams: () => params }),
  useNavigate: () => navigate,
}));
import { ChatPage, Conversation } from "./$conversationId";

const msg = (seq: number, mine: boolean, text: string): MessageView =>
  ({
    id: `m${seq}`,
    seq,
    mine,
    text,
    author: mine ? "Me" : "Sam",
    person_id: mine ? "me" : "sam",
    at: "2026-12-07T11:00:00Z",
    via: "web",
    like_id: null,
  }) as unknown as MessageView;

const conversation = {
  id: "c1",
  kind: "date",
  closed: false,
  other: { id: "h2", display_name: "Sam", example: false },
} as unknown as ConversationView;

beforeEach(() => {
  vi.clearAllMocks();
  server.length = 0;
  look.forget();
  params.conversationId = "c1";
  personId.value = "me";
});

describe("the chat when something is slow, or lost", () => {
  const first = () => ({ ok: true, conversation, messages: [msg(1, false, "Hi there")] });
  const LOST = { ok: false, code: "network", error: "No connection." };
  const box = () => screen.findByLabelText<HTMLTextAreaElement>("Your message");

  it("keeps what was typed while the message was on its way", async () => {
    readMessages.mockResolvedValue(first());
    let arrived: (r: unknown) => void = () => {};
    sendMessage.mockReturnValue(new Promise((resolve) => (arrived = resolve)));
    render(<Conversation />);
    const composer = await box();
    fireEvent.change(composer, { target: { value: "Hello Sam" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    fireEvent.change(composer, { target: { value: "Hello Sam\nAre you on tonight?" } });
    await act(async () => arrived({ ok: true, message: msg(2, true, "Hello Sam") }));
    expect(composer.value).toBe("Are you on tonight?");
  });

  it("empties the box when nothing more was typed", async () => {
    readMessages.mockResolvedValue(first());
    sendMessage.mockResolvedValue({ ok: true, message: msg(2, true, "Hello Sam") });
    render(<Conversation />);
    const composer = await box();
    fireEvent.change(composer, { target: { value: "Hello Sam" } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(composer.value).toBe("");
  });

  it("does not call a chat gone when only the connection was lost, and opens it with Try again", async () => {
    readMessages.mockResolvedValueOnce(LOST);
    render(<Conversation />);
    expect(await screen.findByRole("heading", { name: "Could not reach Cherishly." })).toBeTruthy();
    expect(screen.queryByText(/not here|closed/)).toBeNull();
    readMessages.mockResolvedValue(first());
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await box()).toBeTruthy();
  });

  it("says the same for an earlier chat", async () => {
    params.conversationId = "old_1";
    readEarlierChat.mockResolvedValue(LOST);
    render(<ChatPage />);
    expect(await screen.findByRole("heading", { name: "Could not reach Cherishly." })).toBeTruthy();
    readEarlierChat.mockResolvedValue({
      ok: false,
      code: "not_found",
      error: "There is no such chat.",
    });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "This chat is not here." })).toBeTruthy();
  });
});

describe("Enter in the message box", () => {
  const usual = window.matchMedia;
  const finger = (touch: boolean) => {
    window.matchMedia = ((query: string) => ({
      ...usual(query),
      matches: touch && query === "(pointer: coarse)",
    })) as typeof window.matchMedia;
  };
  afterEach(() => void (window.matchMedia = usual));
  const press = async () => {
    readMessages.mockResolvedValue({ ok: true, conversation, messages: [] });
    sendMessage.mockReturnValue(new Promise(() => {}));
    render(<Conversation />);
    const composer = await screen.findByLabelText("Your message");
    fireEvent.change(composer, { target: { value: "Hello" } });
    return fireEvent.keyDown(composer, { key: "Enter" });
  };

  it("sends on a computer", async () => {
    finger(false);
    await press();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Enter sends, Shift\+Enter makes a new line\./)).toBeTruthy();
  });

  it("is a new line on a phone, and the line under the box says so", async () => {
    finger(true);
    // true: nothing kept the key from doing what it does in a text box
    expect(await press()).toBe(true);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(
      screen.getByText("Text only. Links and phone numbers are fine. Enter makes a new line."),
    ).toBeTruthy();
  });
});

describe("the chat", () => {
  it("closes the composer when a chat ceases to be available", async () => {
    readMessages.mockResolvedValue({
      ok: true,
      conversation,
      messages: [msg(1, false, "Earlier text")],
    });
    sendMessage.mockResolvedValue({
      ok: false,
      code: "not_found",
      error: "There is no conversation c1.",
    });
    render(<Conversation />);

    const composer = await screen.findByLabelText("Your message");
    fireEvent.change(composer, { target: { value: "Hi" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByRole("heading", { name: "This chat is closed." })).toBeVisible();
    expect(screen.queryByLabelText("Your message")).toBeNull();
    expect(screen.queryByText("Earlier text")).toBeNull();
    expect(screen.queryByText(/conversation c1/)).toBeNull();
  });

  it("clears the previous account's chat while loading for a new account", async () => {
    readMessages.mockResolvedValueOnce({
      ok: true,
      conversation,
      messages: [msg(1, false, "Private text")],
    });
    const page = render(<ChatPage />);
    expect(await screen.findByText("Private text")).toBeVisible();
    readMessages.mockReturnValue(new Promise(() => {}));

    personId.value = "someone-else";
    page.rerender(<ChatPage />);

    expect(screen.getByText(/Opening the chat/)).toBeVisible();
    expect(screen.queryByText("Private text")).toBeNull();
    expect(screen.queryByLabelText("Your message")).toBeNull();
  });

  it("shows a message the other person sent just before mine was sent", async () => {
    server.push(msg(1, false, "first one"));
    // the database answers like read_messages: those after the given message, in order
    readMessages.mockImplementation(async (_id: string, o: { after?: string }) => {
      const from = o.after ? (server.find((m) => m.id === o.after)?.seq ?? 0) : 0;
      return { ok: true, conversation, messages: server.filter((m) => m.seq > from) };
    });
    markRead.mockResolvedValue({ ok: true });
    sendMessage.mockImplementation(async (_id: string, text: string) => {
      // Sam's message lands first (seq 2), then mine (seq 3)
      server.push(msg(2, false, "sneaked in"));
      const mine = msg(3, true, text);
      server.push(mine);
      return { ok: true, message: mine };
    });

    render(<Conversation />);
    await screen.findByText("first one");

    fireEvent.change(screen.getByLabelText("Your message"), { target: { value: "my reply" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("my reply");

    // the next poll, whenever it comes
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(screen.getByText("sneaked in")).toBeTruthy());
    const texts = screen.getAllByText(/first one|sneaked in|my reply/).map((e) => e.textContent);
    expect(texts).toEqual(["first one", "sneaked in", "my reply"]);
  });
});

describe("a chat that can only be read", () => {
  const line = (n: number, mine: boolean, text: string, more: object = {}) => ({
    id: `old_3k${n}`,
    mine,
    via: "person",
    text,
    at: `2026-11-1${n}T10:00:00Z`,
    ...more,
  });
  const chat = { id: "old_3k", read_only: true, app: "Harbor", created_at: "2025-11-10T10:00:00Z" };
  const page = (more: object = {}, messages: object[] = []) => ({
    ok: true,
    conversation: { ...chat, ...more },
    messages,
  });

  beforeEach(() => {
    params.conversationId = "old_3k";
  });

  it("shows the words, You and Them, and nothing to write in, to open or to block", async () => {
    readEarlierChat.mockResolvedValue(
      page({}, [
        line(1, false, "Look at https://harbor.example/her-page"),
        line(2, true, "I did.", { person: "Me", person_id: "me" }),
        line(3, false, "And?", { via: "assistant" }),
      ]),
    );
    render(<ChatPage />);
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe(
      "Someone from Harbor",
    );
    const rows = within(screen.getByRole("list", { name: "Messages" })).getAllByRole("listitem");
    expect(rows.map((r) => r.querySelector(".pl-msg-meta span")?.textContent)).toEqual([
      "Them",
      "You",
      "Them",
    ]);
    expect(rows[2]!.textContent).toContain("via assistant");
    expect(
      screen.getByText(
        "You can read this chat. If this person comes here too, you can write to each other again.",
      ),
    ).toBeTruthy();
    // nothing to write in, no picture, and no link but the way back: an address in the words stays words
    expect(document.querySelector("textarea, input, img")).toBeNull();
    expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual(["All chats"]);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Add a note for yourself",
    ]);
    expect(readMessages).not.toHaveBeenCalled();
    expect(markRead).not.toHaveBeenCalled();
    // when it was, so that two of them can be told apart
    expect(document.querySelector(".pl-chathead .pl-fine")?.textContent).toMatch(/2025 to .*2026/);
  });

  it("tells the people of a couple apart: the other side by number, the own one by name", async () => {
    readEarlierChat.mockResolvedValue(
      page({}, [
        line(1, false, "one", { speaker: 1 }),
        line(2, false, "two", { speaker: 2 }),
        line(3, true, "three", { person: "Alex", person_id: "alex" }),
        line(4, true, "four", { person: "Me", person_id: "me" }),
        // who wrote it is no longer in the profile
        line(5, true, "five"),
      ]),
    );
    render(<ChatPage />);
    await screen.findByText("one");
    expect([...document.querySelectorAll(".pl-msg-meta span")].map((s) => s.textContent)).toEqual([
      "Person 1",
      "Person 2",
      "Alex",
      "You",
      "Your side",
    ]);
  });

  it("shows an app's name as plain text, whatever it is", async () => {
    readEarlierChat.mockResolvedValue(page({ app: "<img src=x onerror=alert(1)>" }));
    render(<ChatPage />);
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe(
      "Someone from <img src=x onerror=alert(1)>",
    );
    expect(document.querySelector("img")).toBeNull();
  });

  it("keeps a private note, and takes it away again", async () => {
    let note: string | undefined;
    readEarlierChat.mockImplementation(async () =>
      page(note ? { note } : {}, [line(1, true, "x")]),
    );
    noteEarlierChat.mockImplementation(async (_id: string, text: string) => {
      if (text === "too much") return { ok: false, error: "Keep the note under 1000 characters." };
      note = text;
      return { ok: true, note: text };
    });
    render(<ChatPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Add a note for yourself" }));
    const write = (text: string) => {
      fireEvent.change(screen.getByLabelText("Your note"), { target: { value: text } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    };
    write("too much");
    await screen.findByText("Keep the note under 1000 characters.");
    write("the lighthouse");
    await screen.findByText("Your note: the lighthouse");
    expect(noteEarlierChat).toHaveBeenLastCalledWith("old_3k", "the lighthouse");

    fireEvent.click(screen.getByRole("button", { name: "Change your note" }));
    fireEvent.change(screen.getByLabelText("Your note"), { target: { value: "never saved" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Your note: the lighthouse")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change your note" }));
    write("");
    await screen.findByRole("button", { name: "Add a note for yourself" });
  });

  it("pages back, and goes to the open chat when the other person is here", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const all = Array.from({ length: 70 }, (_, i) => ({
        ...line(1, i % 2 === 0, `line ${i}`),
        id: `old_${i}`,
      }));
      let opened = false;
      readEarlierChat.mockImplementation(async (_id: string, o: { before?: string } = {}) => {
        if (opened) return { ok: true, opened_as: "cv_9" };
        const end = o.before ? all.findIndex((m) => m.id === o.before) : all.length;
        return page({}, all.slice(Math.max(0, end - 50), end));
      });
      render(<ChatPage />);
      await screen.findByText("line 69");
      expect(screen.queryByText("line 19")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Show older messages" }));
      await screen.findByText("line 0");
      expect([...document.querySelectorAll(".pl-msg-text")].map((p) => p.textContent)).toEqual(
        all.map((m) => m.text),
      );
      expect(screen.queryByRole("button", { name: "Show older messages" })).toBeNull();

      opened = true;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(navigate).toHaveBeenCalledWith({
        to: "/chats/$conversationId",
        params: { conversationId: "cv_9" },
        replace: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens at once when the account was just read and the other person is here", async () => {
    readEarlierChat.mockResolvedValue(page({}, [line(1, true, "still to read only")]));
    render(<ChatPage />);
    await screen.findByText("still to read only");
    readEarlierChat.mockResolvedValue({ ok: true, opened_as: "cv_9" });
    act(() => look.tell({ end: "read", times: 1 }));
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: "/chats/$conversationId",
        params: { conversationId: "cv_9" },
        replace: true,
      }),
    );
  });

  it("says so when there is no such chat", async () => {
    readEarlierChat.mockResolvedValue({ ok: false, error: "There is no conversation old_3k." });
    render(<ChatPage />);
    await screen.findByText("This chat is not here.");
  });
});

describe("a chat that opened again", () => {
  const shown = () =>
    [...document.querySelectorAll(".pl-messages > li")].map(
      (li) => li.querySelector(".pl-msg-text")?.textContent ?? `(${li.textContent})`,
    );
  const old = (seq: number, id: string, mine: boolean, text: string, from = "Harbor") => ({
    ...msg(seq, mine, text),
    id,
    from,
    at: "2026-11-01T10:00:00Z",
  });

  it("has the older words above, with names, and one line that both can write again", async () => {
    const joined = { ...conversation, joined_at: "2026-12-07T10:30:00.000Z", history: 1 };
    let answer: { ok: true; conversation: ConversationView; messages: MessageView[] } = {
      ok: true,
      conversation: joined,
      messages: [old(0, "old_a_you", false, "so long ago"), old(0, "old_b_me", true, "indeed")],
    };
    readMessages.mockImplementation(async () => answer);
    render(<ChatPage />);
    await screen.findByText("so long ago");
    expect(shown()).toEqual([
      "(From Harbor)",
      "so long ago",
      "indeed",
      "(Now on Cherishly. You can write to each other again.)",
    ]);
    expect(document.querySelector(".pl-msg.is-theirs .pl-msg-meta span")?.textContent).toBe("Sam");
    // it is a chat like any other now
    expect(screen.getByLabelText("Your message")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Block" })).toBeTruthy();

    // a new message, and then older lines that the other account brought in later
    answer = { ok: true, conversation: joined, messages: [msg(1, false, "there you are")] };
    document.dispatchEvent(new Event("visibilitychange"));
    await screen.findByText("there you are");
    expect(shown().slice(-2)).toEqual([
      "(Now on Cherishly. You can write to each other again.)",
      "there you are",
    ]);
    answer = {
      ok: true,
      conversation: { ...joined, history: 2 },
      messages: [
        old(0, "old_a_you", false, "so long ago"),
        old(0, "old_c_you", false, "one more from then", "Meadow"),
        old(0, "old_b_me", true, "indeed"),
        msg(1, false, "there you are"),
      ],
    };
    document.dispatchEvent(new Event("visibilitychange"));
    await screen.findByText("one more from then");
    expect(shown()).toEqual([
      "(From Harbor)",
      "so long ago",
      "(From Meadow)",
      "one more from then",
      "(From Harbor)",
      "indeed",
      "(Now on Cherishly. You can write to each other again.)",
      "there you are",
    ]);
  });

  it("leaves a chat that never was elsewhere as it is", async () => {
    readMessages.mockResolvedValue({ ok: true, conversation, messages: [msg(1, false, "hello")] });
    render(<ChatPage />);
    await screen.findByText("hello");
    expect(shown()).toEqual(["hello"]);
  });
});
