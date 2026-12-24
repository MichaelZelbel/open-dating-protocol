import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => () => ({}),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.stubGlobal(
  "IntersectionObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

import { TOOLS } from "@/protocol/mcp";
import { Protocol as Page } from "./protocol";

// The Protocol page's guide said only a person can block or report, while an assistant with a
// personal address may do both, and that a new profile shows in Browse at once, though the app
// may check it first and shows it only where it fits (old bug lists #161).
describe("the Protocol page agrees with what the assistant can do", () => {
  it("does not list blocking or reporting as things only a person can do", () => {
    const { container } = render(<Page />);
    const person = container.querySelector("#person")!;
    expect(person.textContent).toContain("Run the account");
    expect(person.textContent).not.toMatch(/block|report/i);
    // and the assistant has both, so the page's "neither lacks an action" holds
    const keyed = TOOLS.map((t) => t.name);
    expect(keyed).toEqual(expect.arrayContaining(["block_profile", "report_profile"]));
  });

  it("promises no moment at which a new profile shows in Browse", () => {
    const { container } = render(<Page />);
    expect(container.textContent).not.toMatch(/as soon as it is created|shows in Browse at once/);
    expect(container.textContent).toContain(
      "A profile shows in Browse to the profiles it fits both ways.",
    );
    const create = TOOLS.find((t) => t.name === "create_profile")!;
    expect(create.description).not.toMatch(/at once/);
  });
});

// Release 0.14.0 "Chats you keep": chats live in the member's own account and can go along.
describe("the Protocol page says what is true about chats", () => {
  const text = () => render(<Page />).container.textContent ?? "";

  it("says that chats go along, with whom one can write on, and what stays behind", () => {
    const t = text();
    expect(t).toContain("Your dating profile and your chats live in your own AT account");
    expect(t).toContain("Each message is also kept in the account of both people.");
    expect(t).toContain("That app may use them only to show them to you.");
    expect(t).toContain("you can write on when the other person is there too");
    expect(t).toContain("you can read the chat, but not write");
    expect(t).toContain("It shows no name, picture or link, and the app does not say why.");
    expect(t).toContain("Likes and matches without a chat stay behind.");
    expect(t).toContain("Chats are not end-to-end encrypted.");
    expect(t).toContain(
      "a block holds only where that app knows the old chat and the person comes with the same account.",
    );
  });

  it("no longer says that chats stay with the app", () => {
    const t = text();
    expect(t).not.toContain("keeps its own likes and chats");
    expect(t).not.toContain("keeps its own likes, chats and a matching copy");
  });

  it("says that a partner with a login reads every chat of the account", () => {
    expect(text()).toContain(
      "They can read all the chats of the account, also earlier ones from another app.",
    );
  });
});

