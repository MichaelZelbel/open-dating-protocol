import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "@/lib/cherishly/api";

const look = vi.hoisted(() => ({ reading: false, end: null as string | null, times: 0 }));
vi.mock("@/lib/open-dating/chat-import", () => ({ useChatLook: () => look }));
vi.mock("@/config/settings", () => ({ appName: () => "Harbor" }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));
import { WaitingNotice } from "./ReadingNotice";

const me = (more: Partial<Me>) => ({ person_id: "p1", ...more }) as Me;
beforeEach(() => {
  look.end = null;
});

describe("why the member's own profile does not show yet", () => {
  it("says nothing when it shows, and what it said before while it is checked", () => {
    const { container, rerender } = render(<WaitingNotice me={me({})} />);
    expect(container.textContent).toBe("");
    rerender(<WaitingNotice me={null} />);
    expect(container.textContent).toBe("");
    rerender(<WaitingNotice me={me({ checking: true })} />);
    expect(container.textContent).toBe("Your profile is being checked and will show shortly.");
  });

  it("says that it first looks who is blocked elsewhere, also when the check waits too", () => {
    const { container } = render(<WaitingNotice me={me({ reading: true, checking: true })} />);
    expect(screen.getByRole("status").textContent).toBe(
      "We first look at who you blocked in other dating apps. Until that is done, nobody sees your profile and you see nobody.",
    );
    expect(container.querySelectorAll("section")).toHaveLength(1);
  });

  it("is never a dead end: it goes on trying, or says where to go", () => {
    look.end = "away";
    const { rerender } = render(<WaitingNotice me={me({ reading: true })} />);
    expect(screen.getByRole("status").textContent).toMatch(/We keep trying\.$/);
    look.end = "shut";
    rerender(<WaitingNotice me={me({ reading: true })} />);
    expect(screen.getByRole("status").textContent).toContain("until Harbor can see");
    expect(screen.getByRole("link").getAttribute("href")).toBe("/account");
    look.end = "unlinked";
    rerender(<WaitingNotice me={me({ reading: true })} />);
    expect(screen.getByRole("link").getAttribute("href")).toBe("/open-dating");
  });
});
