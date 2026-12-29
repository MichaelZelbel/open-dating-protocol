// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const SPACE = `at:space/${DID}/com.opendatingprotocol.datingSpace/profile`;

const world = vi.hoisted(() => ({
  me: null as Record<string, unknown> | null,
  login: "login-one" as string | null,
  account: null as { did: string; state: string } | null,
  link: null as { did: string; space_uri: string | null } | null,
  /** the profile record in the member's account; undefined: this browser may not open it */
  record: undefined as Record<string, unknown> | null | undefined,
  listings: [] as unknown[],
  /** the profiles this app's own database shows */
  here: [] as unknown[],
  gate: false,
  /** the choices a part of the build adds at the top of "Where is your account?" */
  choices: [] as React.ComponentType<{ go: (to: { known: string }) => void; busy: boolean }>[],
  goToHome: vi.fn(),
  finishReturn: vi.fn(),
  bind: vi.fn(),
  ensureListing: vi.fn(),
  finish: vi.fn(),
  navigate: vi.fn(),
  notify: vi.fn(),
  reload: vi.fn(),
  opened: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    search,
  }: {
    children: React.ReactNode;
    to: string;
    search?: Record<string, string>;
  }) => <a href={search ? `${to}?${new URLSearchParams(search)}` : to}>{children}</a>,
  useNavigate: () => world.navigate,
  useRouterState: () => "/open-dating",
}));
vi.mock("@/state/demo", () => ({
  useDemo: () => ({
    me: world.me,
    ready: true,
    state: { households: [], listings: world.here, likes: [] },
    finish: world.finish,
    notify: world.notify,
    reload: world.reload,
  }),
}));
vi.mock("@/lib/cherishly/use-login-id", () => ({ useLoginId: () => world.login }));
vi.mock("@/lib/cherishly/client", () => ({
  db: () => ({ rpc: async () => ({ data: world.link, error: null }) }),
}));
vi.mock("@/extensions/registry", async (original) => ({
  ...(await original<object>()),
  profileGates: () => (world.gate ? [() => <p>Cherishly is not open yet.</p>] : []),
  connectChoices: () => world.choices,
}));
vi.mock("@/lib/open-dating/auth", () => ({
  LAB_ENABLED: false,
  restoreSpace: async (...args: unknown[]) => {
    world.opened(...args);
    if (world.record === undefined) return null;
    return {
      did: DID,
      space: {
        getProfile: async () => world.record,
        listRecords: async () => world.listings.map((value, i) => ({ rkey: String(i), value })),
        putRawRecord: async () => undefined,
      },
    };
  },
}));
vi.mock("@/lib/open-dating/bridge", () => ({
  validTiming: () => true,
  bindPortableProfile: world.bind,
  ensureCherishlyListing: world.ensureListing,
}));
vi.mock("@/lib/open-dating/own-account", async (original) => ({
  ...(await original<object>()),
  myDatingAccount: async () => world.account,
}));
vi.mock("@/lib/open-dating/connect-account", async (original) => ({
  ...(await original<object>()),
  accountHomes: async () => [
    { id: "public", name: "Open Dating Protocol", url: "https://pds.example.org", clientId: "x" },
    { id: "second", name: "Second home", url: "https://pds.second.example", clientId: "y" },
    { id: "twin-a", name: "Twin home", url: "https://pds.a.example:9443", clientId: "z" },
    { id: "twin-b", name: "twin home", url: "https://pds.b.example", clientId: "w" },
  ],
  goToHome: world.goToHome,
  finishReturn: world.finishReturn,
}));
vi.mock("./OldProfileRepair", () => ({ OldProfileRepair: () => <p>The old repair</p> }));

import { DRAFT_KEY } from "@/lib/draft";
import {
  holdAccountReturn,
  noteLeaving,
  takeAccountReturn,
} from "@/lib/open-dating/account-return";
import { ConnectError } from "@/lib/open-dating/connect-account";
import { ConnectAccount } from "./ConnectAccount";

const words = (...values: string[]) => values.map((value) => ({ value }));
const kira = { memberKey: "kira", name: "Kira", age: 29, genders: words("Woman") };
const tom = { memberKey: "tom", name: "Tom", age: 31, genders: words("Man") };
const profile = (...people: object[]) => ({
  $type: "com.opendatingprotocol.profile",
  displayName: people.map((person) => (person as { name: string }).name).join(" & "),
  people,
});
const wishes = {
  headline: "Hello from me",
  meet: words("Woman"),
  openTo: words("dating"),
  where: words("call"),
  timing: { kind: "open" },
  status: "on",
  createdAt: "2026-12-01T00:00:00.000Z",
};
const comeBack = (answer = "state=s&code=c") => {
  window.history.replaceState(null, "", `/open-dating#${answer}`);
  holdAccountReturn();
};
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const problem = async () => (await screen.findByRole("alert")).textContent;

beforeEach(() => {
  vi.resetAllMocks();
  takeAccountReturn();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/open-dating");
  Object.assign(world, {
    me: { person_id: "p_me", name: "Kira", age: 29, finished: true, household_id: null },
    login: "login-one",
    account: null,
    link: null,
    record: undefined,
    listings: [],
    here: [],
    gate: false,
    choices: [],
  });
  world.finish.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

describe("choosing where the account is", () => {
  it("asks someone who is not signed in for their email first", () => {
    Object.assign(world, { me: null, login: null });
    render(<ConnectAccount />);
    expect(
      screen.getByText(
        "Sign in with your email first. After that you choose where your dating account is.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Sign in").getAttribute("href")).toBe("/signin?next=%2Fopen-dating");
  });

  it("shows a home's name, and its address only where two homes share a name", async () => {
    render(<ConnectAccount />);
    await screen.findByText("Where is your account?");
    expect(screen.queryByText("pds.example.org")).toBeNull();
    expect(screen.queryByText("pds.second.example")).toBeNull();
    expect(screen.getByText("pds.a.example:9443")).toBeTruthy();
    expect(screen.getByText("pds.b.example")).toBeTruthy();
  });

  it("names the known homes, says what to do without a password, and goes there", async () => {
    render(<ConnectAccount />);
    expect(await screen.findByText("Where is your account?")).toBeTruthy();
    expect(
      screen.getByText(
        "If you never chose a password, press “Forgot?” on the next page and use the code from the email.",
      ),
    ).toBeTruthy();
    expect(document.querySelector("input[type=password]")).toBeNull();
    press(/Open Dating Protocol/);
    expect(world.goToHome).toHaveBeenCalledWith({ known: "https://pds.example.org" }, "login-one");
    // looking around made no account
    expect(world.opened).not.toHaveBeenCalled();
  });

  it("is as before without a part that adds a choice: the known homes come first", async () => {
    render(<ConnectAccount />);
    await screen.findByText("Where is your account?");
    const names = [...document.querySelectorAll(".pl-homes > button")].map((b) => b.textContent);
    expect(names[0]).toContain("Open Dating Protocol");
    expect(screen.queryByText(/My Bluesky account/)).toBeNull();
  });

  it("puts a choice a part adds first, and it leaves for the connect step when pressed", async () => {
    world.choices = [
      ({ go, busy }) => (
        <button type="button" disabled={busy} onClick={() => go({ known: DID })}>
          My Bluesky account
        </button>
      ),
    ];
    render(<ConnectAccount />);
    await screen.findByText("Where is your account?");
    const first = document.querySelector(".pl-homes")!.firstElementChild!;
    expect(first.textContent).toBe("My Bluesky account");
    // nothing is connected by looking
    expect(world.goToHome).not.toHaveBeenCalled();
    press("My Bluesky account");
    expect(world.goToHome).toHaveBeenCalledWith({ known: DID }, "login-one");
  });

  it("takes an address or a handle for somewhere else, and says when it leads nowhere", async () => {
    world.goToHome.mockRejectedValue(new ConnectError("No home answers there."));
    render(<ConnectAccount />);
    fireEvent.click(await screen.findByRole("button", { name: "Somewhere else" }));
    fireEvent.change(screen.getByLabelText("The address of its home, or your handle"), {
      target: { value: "anna.example.com" },
    });
    press("Go there");
    expect(world.goToHome).toHaveBeenCalledWith({ typed: "anna.example.com" }, "login-one");
    expect(await problem()).toBe("No home answers there.");
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Go there" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
  });

  it("stands behind the same rule as making a profile before the opening", async () => {
    world.gate = true;
    render(<ConnectAccount />);
    expect(await screen.findByText("Cherishly is not open yet.")).toBeTruthy();
    expect(screen.queryByText("Where is your account?")).toBeNull();
  });
});

describe("coming back from the home", () => {
  const connected = () =>
    world.finishReturn.mockImplementation(async () => {
      world.account = { did: DID, state: "own" };
      return DID;
    });

  it("shows the profile found and uses it as it is, without another account", async () => {
    connected();
    Object.assign(world, { record: profile(kira), listings: [wishes] });
    comeBack();
    render(<ConnectAccount />);
    expect(await screen.findByText("Is this your profile?")).toBeTruthy();
    expect(screen.getByText("Kira, 29")).toBeTruthy();
    expect(world.finishReturn).toHaveBeenCalledTimes(1);
    expect(world.finishReturn.mock.calls[0]?.[1]).toBe("login-one");
    press("Use this profile on Cherishly");
    await waitFor(() => expect(world.navigate).toHaveBeenCalled());
    expect(world.finish.mock.calls[0]?.[0]).toMatchObject({
      keep_profile: true,
      household: { kind: "single", partners: [] },
      listing: { meet: ["Woman"], open_to: ["dating"], where: ["call"] },
    });
    expect(window.sessionStorage.getItem(`odp_import_owner:${DID}`)).toBe("kira");
    expect(world.notify).toHaveBeenCalledWith("Your profile is on Cherishly now.");
    expect(world.navigate).toHaveBeenCalledWith({ to: "/profile", replace: true });
  });

  it("asks which person is them when the profile has several", async () => {
    connected();
    Object.assign(world, { record: profile(kira, tom), listings: [wishes] });
    comeBack();
    render(<ConnectAccount />);
    expect(await screen.findByText("Which of them is you?")).toBeTruthy();
    const use = screen.getByRole("button", {
      name: "Use this profile on Cherishly",
    }) as HTMLButtonElement;
    expect(use.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Tom, 31"));
    fireEvent.click(use);
    await waitFor(() => expect(world.finish).toHaveBeenCalled());
    expect(window.sessionStorage.getItem(`odp_import_owner:${DID}`)).toBe("tom");
    expect(world.finish.mock.calls[0]?.[0].household.partners).toMatchObject([{ name: "Kira" }]);
  });

  it("asks only for the rest when the profile does not say everything", async () => {
    connected();
    world.record = profile(kira);
    comeBack();
    render(<ConnectAccount />);
    fireEvent.click(await screen.findByRole("button", { name: "Use this profile on Cherishly" }));
    await waitFor(() =>
      expect(world.navigate).toHaveBeenCalledWith({ to: "/profile/new", replace: true }),
    );
    expect(world.finish).not.toHaveBeenCalled();
    expect(world.notify).toHaveBeenCalledWith(
      "We filled in what your profile says. Please answer the rest.",
      "stays",
    );
    expect(window.localStorage.getItem(DRAFT_KEY)).toContain("Kira");
  });

  it("finishes the connection when the profile was made here already", async () => {
    connected();
    Object.assign(world, {
      record: profile(kira),
      me: { ...world.me, household_id: "hh_me" },
      here: [{ id: "li_me", household_id: "hh_me", status: "on" }],
    });
    comeBack();
    render(<ConnectAccount />);
    fireEvent.click(await screen.findByRole("button", { name: "Use this profile on Cherishly" }));
    await waitFor(() => expect(world.bind).toHaveBeenCalledWith("kira"));
    expect(world.ensureListing).toHaveBeenCalled();
    expect(world.finish).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(world.navigate).toHaveBeenCalledWith({ to: "/profile", replace: true }),
    );
  });

  it("goes on to the normal profile steps with an account that has no profile", async () => {
    connected();
    world.record = null;
    comeBack();
    render(<ConnectAccount />);
    await waitFor(() =>
      expect(world.navigate).toHaveBeenCalledWith({ to: "/profile/new", replace: true }),
    );
    expect(world.notify).toHaveBeenCalledWith("Your account is connected. Now make your profile.");
  });

  it("thanks a member who allowed the app again", async () => {
    world.link = { did: DID, space_uri: SPACE };
    world.me = { ...world.me, household_id: "hh_me" };
    connected();
    world.record = profile(kira);
    comeBack();
    render(<ConnectAccount />);
    expect(await screen.findByText(/Your dating account is connected/)).toBeTruthy();
    expect(world.notify).toHaveBeenCalledWith(
      "Thank you. Cherishly can keep your profile and chats up to date again.",
    );
  });

  it("says why it did not work, with the choice below it", async () => {
    world.finishReturn.mockRejectedValue(new ConnectError("Another person has this account."));
    comeBack("state=s&error=access_denied");
    render(<ConnectAccount />);
    expect(await problem()).toBe("Another person has this account.");
    expect(await screen.findByText("Where is your account?")).toBeTruthy();
  });

  it("offers the permission again when only the sharing list was missing", async () => {
    world.finishReturn.mockImplementation(async () => {
      world.account = { did: DID, state: "own" };
      throw new ConnectError("Your account is connected, but not shown yet.", true);
    });
    world.record = profile(kira);
    comeBack();
    render(<ConnectAccount />);
    expect(await problem()).toBe("Your account is connected, but not shown yet.");
    fireEvent.click(await screen.findByRole("button", { name: "Allow Cherishly" }));
    expect(world.goToHome).toHaveBeenCalledWith({ known: DID }, "login-one");
  });

  it("notices a window that was closed on the way, once", async () => {
    noteLeaving("login-one");
    render(<ConnectAccount />);
    expect(await problem()).toBe(
      "You did not finish at your account's home, so nothing was changed. Try again when you are ready.",
    );
    cleanup();
    render(<ConnectAccount />);
    expect(await screen.findByText("Where is your account?")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is ready again when the browser's back button brings the page back", async () => {
    world.goToHome.mockImplementation(() => {
      noteLeaving("login-one");
      return new Promise(() => undefined);
    });
    render(<ConnectAccount />);
    fireEvent.click(await screen.findByRole("button", { name: /Second home/ }));
    act(() => {
      window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    });
    expect(await problem()).toMatch(/^You did not finish at your account's home/);
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: /Second home/ }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
  });

  it("claims no broken-off sign-in when the back button came from somewhere else", async () => {
    render(<ConnectAccount />);
    await screen.findByRole("button", { name: /Second home/ });
    act(() => {
      window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    });
    await screen.findByRole("button", { name: /Second home/ });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("everyone else", () => {
  it.each([
    [
      "a member whose account the app keeps",
      { account: { did: DID, state: "managed" }, link: { did: DID, space_uri: SPACE } },
      "Cherishly already keeps a dating account for you, so there is nothing to connect.",
    ],
    [
      "someone who is part of a partner's profile",
      { link: { did: DID, space_uri: SPACE } },
      "You are part of a profile that someone else made. It is kept in their account, so there is nothing for you to connect.",
    ],
    ["a profile from the first months", { link: { did: DID, space_uri: null } }, "The old repair"],
  ])("is told what is true for them: %s", async (_name, setup, sentence) => {
    Object.assign(world, setup, { me: { ...world.me, household_id: "hh_me" } });
    render(<ConnectAccount />);
    expect(await screen.findByText(sentence)).toBeTruthy();
    expect(world.opened).not.toHaveBeenCalled();
  });

  it("is asked in one sentence after choosing their own password", async () => {
    Object.assign(world, {
      account: { did: DID, state: "own_password" },
      link: { did: DID, space_uri: SPACE },
      me: { ...world.me, household_id: "hh_me" },
    });
    render(<ConnectAccount />);
    expect(
      await screen.findByText(
        "You chose your own password for your account. Allow Cherishly again to keep your profile and chats up to date. Until then, some people may not find you here.",
      ),
    ).toBeTruthy();
    press("Allow Cherishly again");
    expect(world.goToHome).toHaveBeenCalledWith({ known: DID }, "login-one");
  });
});
