import { act, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DemoProvider, useDemo } from "@/state/demo";
import { Shell } from "./Chrome";

// the page as every route shows it: the provider that notifies, and the frame around the page
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => vi.fn(),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ location: { pathname: "/browse", href: "/browse", search: {} } }),
}));
vi.mock("@/lib/cherishly/api", () => ({
  loadBrowse: () => new Promise(() => {}),
  finishWizard: vi.fn(),
  invalidateSpaceIndex: vi.fn(),
  pendingInvite: () => Promise.resolve(null),
  runAction: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock("@/lib/cherishly/client", () => ({
  storedLogin: () => false,
  db: () => ({
    auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) },
  }),
}));
vi.mock("@/lib/open-dating/bridge", () => ({ syncPortableFromState: vi.fn() }));

const LONG =
  "It is a match, as friends. Their message is the first one in your chat with Rowan and Kit.";
const Page = () => {
  const { notify } = useDemo();
  return (
    <main>
      <h1>Browse</h1>
      <button type="button" onClick={() => notify("Your like was sent.")}>
        Like
      </button>
      <button type="button" onClick={() => notify(LONG)}>
        Long
      </button>
      <button type="button" onClick={() => notify("That did not work.", "stays")}>
        Fail
      </button>
    </main>
  );
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the short notice", () => {
  it("is a line between the header and the page, is read out, and goes away by itself", async () => {
    const { container } = render(
      <DemoProvider>
        <Shell>
          <Page />
        </Shell>
      </DemoProvider>,
    );
    // a screen reader reads out only what appears in a region that was there before
    const region = container.querySelector(".pl-toast-region")!;
    expect(region.getAttribute("role")).toBe("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toBe("");
    expect(container.querySelectorAll(".pl-toast-region")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Like" }));
    expect(container.querySelector(".pl-toast-region")).toBe(region);
    expect(region.textContent).toBe("Your like was sent.");
    const after = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(container.querySelector("header")!.compareDocumentPosition(region) & after).toBe(after);
    expect(region.compareDocumentPosition(screen.getByRole("heading")) & after).toBe(after);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4300);
    });
    expect(region.textContent).toBe("");
  });

  const open = () => {
    const { container } = render(
      <DemoProvider>
        <Shell>
          <Page />
        </Shell>
      </DemoProvider>,
    );
    return container.querySelector(".pl-toast-region")!;
  };
  const wait = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  it("gives a long notice the time it takes to read it", async () => {
    const region = open();
    fireEvent.click(screen.getByRole("button", { name: "Long" }));
    await wait(8000);
    expect(region.textContent).toBe(LONG);
    await wait(1500);
    expect(region.textContent).toBe("");
  });

  it("keeps an error until it is closed, also when another notice comes and goes", async () => {
    const region = open();
    const fail = screen.getByRole("button", { name: "Fail" });
    fail.focus();
    fireEvent.click(fail);
    await wait(60_000);
    expect(region.textContent).toContain("That did not work.");
    fireEvent.click(screen.getByRole("button", { name: "Like" }));
    expect(region.textContent).toContain("Your like was sent.");
    expect(region.textContent).toContain("That did not work.");
    await wait(4300);
    expect(region.textContent).not.toContain("Your like was sent.");
    // the same error again is one notice, not two
    fireEvent.click(fail);
    expect(screen.getAllByText("That did not work.")).toHaveLength(1);
    // closed with the keyboard, the keyboard is back where it was
    const close = screen.getByRole("button", { name: "Close" });
    close.focus();
    fireEvent.click(close, { detail: 0 });
    expect(region.textContent).toBe("");
    expect(document.activeElement).toBe(fail);
  });

  it("takes room of its own on a phone, where it would lie on the title otherwise", () => {
    const css = readFileSync("src/styles.css", "utf8").replaceAll("\r\n", "\n");
    const rule = css.slice(css.indexOf("On a phone the notice is a line of its own"));
    expect(rule.slice(0, rule.indexOf("}"))).toContain("position: sticky");
  });
});
