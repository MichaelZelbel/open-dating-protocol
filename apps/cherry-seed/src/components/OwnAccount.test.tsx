// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const world = vi.hoisted(() => ({
  path: "/browse",
  me: { person_id: "p_me", household_id: "hh_me" } as Record<string, unknown> | null,
  account: null as { did: string; state: string } | null,
  permitted: false,
  opened: vi.fn(),
  goToHome: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
  useRouterState: () => world.path,
}));
vi.mock("@/state/demo", () => ({ useDemo: () => ({ me: world.me }) }));
vi.mock("@/lib/cherishly/use-login-id", () => ({ useLoginId: () => "login-one" }));
vi.mock("@/lib/cherishly/client", () => ({
  db: () => ({ rpc: async () => ({ data: world.account, error: null }) }),
}));
vi.mock("@/lib/open-dating/auth", () => ({
  restoreSpace: async () => {
    world.opened();
    return world.permitted ? {} : null;
  },
}));
vi.mock("@/lib/open-dating/connect-account", async (original) => ({
  ...(await original<object>()),
  goToHome: world.goToHome,
}));

import { tellAccountChanged } from "@/lib/open-dating/own-account";
import { ConnectError } from "@/lib/open-dating/connect-account";
import { AllowAgainNotice, OwnAccountSettings } from "./OwnAccount";

const AGAIN =
  "You chose your own password for your account. Allow Cherishly again to keep your profile and chats up to date. Until then, some people may not find you here.";
const HERE = "Allow Cherishly on this device to keep your profile and chats up to date.";
const settled = () => act(async () => void (await new Promise((done) => setTimeout(done, 5))));

beforeEach(() => {
  vi.resetAllMocks();
  window.sessionStorage.clear();
  Object.assign(world, {
    path: "/browse",
    me: { person_id: "p_me", household_id: "hh_me" },
    account: { did: DID, state: "own_password" },
    permitted: false,
  });
});
afterEach(cleanup);

describe("the line in the app", () => {
  it("asks once more after the member chose their own password, with one button to their home", async () => {
    render(<AllowAgainNotice />);
    expect(await screen.findByText(AGAIN)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Allow Cherishly again" }));
    expect(world.goToHome).toHaveBeenCalledWith({ known: DID }, "login-one");
  });

  it("is gone after the member allowed it again", async () => {
    render(<AllowAgainNotice />);
    await screen.findByText(AGAIN);
    Object.assign(world, { account: { did: DID, state: "own" }, permitted: true });
    act(() => tellAccountChanged());
    await waitFor(() => expect(screen.queryByText(AGAIN)).toBeNull());
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("stays away for the rest of the visit after Not now", async () => {
    render(<AllowAgainNotice />);
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(screen.queryByText(AGAIN)).toBeNull();
    cleanup();
    render(<AllowAgainNotice />);
    await settled();
    expect(screen.queryByText(AGAIN)).toBeNull();
  });

  it("asks the owner of their own account on a device where the app is not allowed", async () => {
    world.account = { did: DID, state: "own" };
    render(<AllowAgainNotice />);
    expect(await screen.findByText(HERE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Allow Cherishly" })).toBeTruthy();
  });

  it.each([
    ["a member whose account the app keeps", { account: { did: DID, state: "managed" } }],
    ["a member without an account", { account: null }],
    ["someone without a profile here", { me: { person_id: "p_me", household_id: null } }],
    ["a visitor", { me: null }],
    ["the page that says it itself", { path: "/open-dating" }],
  ])("says nothing to %s", async (_name, setup) => {
    Object.assign(world, setup);
    const { container } = render(<AllowAgainNotice />);
    await settled();
    expect(container.innerHTML).toBe("");
  });

  it("never opens, or makes, an account for a member whose account the app keeps", async () => {
    world.account = { did: DID, state: "managed" };
    render(<AllowAgainNotice />);
    await settled();
    expect(world.opened).not.toHaveBeenCalled();
  });

  it("says in one sentence when the home does not answer, and can be pressed again", async () => {
    world.goToHome.mockRejectedValue(new ConnectError("The home does not answer."));
    render(<AllowAgainNotice />);
    const button = await screen.findByRole("button", { name: "Allow Cherishly again" });
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toBe("The home does not answer.");
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("the account settings", () => {
  it("say that nothing is to do while the app is allowed on this device", async () => {
    Object.assign(world, { account: { did: DID, state: "own" }, permitted: true });
    render(<OwnAccountSettings />);
    expect(await screen.findByText("Your own dating account")).toBeTruthy();
    expect(
      screen.getByText("Cherishly is allowed on this device, so there is nothing to do."),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("lead back to a profile that was never connected", async () => {
    Object.assign(world, {
      account: { did: DID, state: "own" },
      permitted: true,
      me: { person_id: "p_me", household_id: null },
    });
    render(<OwnAccountSettings />);
    const link = await screen.findByText("Go on with the profile in your account");
    expect(link.getAttribute("href")).toBe("/open-dating");
  });

  it("show nothing to everyone else", async () => {
    world.account = { did: DID, state: "managed" };
    const { container } = render(<OwnAccountSettings />);
    await settled();
    expect(container.innerHTML).toBe("");
  });
});
