import { beforeEach, describe, expect, it, vi } from "vitest";

// A member whose dating account is their own (issue #331): the profile they bring is used, not made
// again; and what leaving and deleting everything do in it, and in an account the app keeps.
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const US = "https://accounts.home.example/apps/cherishly";
const HOME = "https://home.example";
const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  invoke: vi.fn(),
  link: null as unknown,
  existing: null as unknown,
  shut: false,
  home: "https://home.example",
  steps: [] as unknown[],
  /** the step that fails, with the home's status */
  fails: {} as Record<string, number>,
  copy: vi.fn(),
}));
const step = vi.hoisted(() => (name: string) => async (...args: unknown[]) => {
  if (mocks.fails[name]) throw Object.assign(new Error(name), { status: mocks.fails[name] });
  mocks.steps.push([name, ...args]);
});

vi.mock("./client", () => ({
  db: () => ({
    rpc: async () => ({ data: mocks.link, error: null }),
    functions: { invoke: mocks.invoke },
    auth: { signOut: async () => ({ error: null }) },
    storage: {
      from: () => ({
        remove: async () => {
          mocks.steps.push(["picture"]);
          return { error: null };
        },
      }),
    },
  }),
}));
vi.mock("./rpc", () => ({ call: mocks.call }));
vi.mock("./local-leftovers", () => ({ clearLocalLeftovers: async () => undefined }));
vi.mock("@/lib/open-dating/auth", () => ({
  LAB_ENABLED: false,
  OwnerSpaceRequired: class OwnerSpaceRequired extends Error {},
  requireOwnerSpace: () => {},
  dropPermission: step("permission"),
  restoreSpace: async () =>
    mocks.shut
      ? null
      : {
          did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
          own: true,
          managed: false,
          ownerSpace: true,
          request: "the member's own request",
          home: async () => mocks.home,
          space: {
            getProfile: async () => mocks.existing,
            putRawRecord: step("profile"),
            saveListing: step("listing"),
          },
        },
}));
vi.mock("@/lib/open-dating/bridge", () => ({
  savePortableProfile: step("new profile"),
  bindPortableProfile: step("link"),
}));
vi.mock("@/lib/open-dating/account-space", () => ({
  removeOurListing: step("our listing"),
  deleteChats: step("chats"),
  stopReadingChats: step("chat readers"),
  deleteProfile: step("own profile"),
  endSpaces: step("intimate"),
  stopSharing: step("sharing"),
}));
vi.mock("@/lib/open-dating/connect-account", () => ({
  accountHomes: async () => [
    {
      id: "public",
      name: "Public Home",
      url: "https://home.example/",
      clientId: "https://accounts.home.example/apps/cherishly",
    },
  ],
}));
vi.mock("@/extensions/registry", () => ({ runAfterSave: () => {} }));
vi.mock("@/lib/open-dating/chat-copies", () => ({ copyChatsSoon: mocks.copy }));

import { ProtocolError } from "@/protocol/rules";
import {
  deleteAccount,
  finishWizard,
  leaveCherishly,
  lookAtLeaving,
  type FinishInput,
} from "./api";

const person = (memberKey: string, name: string, age: number) => ({
  memberKey,
  name,
  age,
  genders: [{ value: "Woman" }],
});
const input: FinishInput = {
  household: {
    kind: "couple",
    me: { genders: ["Woman"] },
    partners: [{ id: "member:tom", name: "Tom", genders: ["Man"], age: 32 }],
    about: "New words",
  },
  listing: { meet: ["Woman"], open_to: ["dating"], where: ["call"], headline: "Hello" },
};
const names = () => mocks.steps.map((item) => (item as unknown[])[0]);

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  sessionStorage.clear();
  Object.assign(mocks, {
    link: null,
    shut: false,
    home: HOME,
    steps: [],
    fails: {},
    existing: {
      $type: "com.opendatingprotocol.profile",
      displayName: "Kira & Tom",
      people: [person("kira", "Kira", 29), person("tom", "Tom", 31)],
    },
  });
  mocks.call.mockImplementation(async (_rpc: unknown, fn: string) =>
    fn === "browse_view"
      ? {
          state: { households: [], listings: [], likes: [] },
          me: { person_id: "p_me", name: "Kira", age: 29, household_id: null },
        }
      : { id: "li_new", household_id: "hh_new" },
  );
});

describe("a profile brought from another app", () => {
  it("is linked as it is, with this app's listing beside it", async () => {
    sessionStorage.setItem(`odp_import_owner:${DID}`, "kira");
    expect(await finishWizard({ ...input, keep_profile: true })).toMatchObject({ ok: true });
    expect(mocks.steps).toEqual([
      ["listing", DID, { id: "li_new", household_id: "hh_new" }],
      ["link", "kira"],
    ]);
  });

  it("takes the member's new answers in, and tells the database nothing it cannot know", async () => {
    sessionStorage.setItem(`odp_import_owner:${DID}`, "kira");
    expect(await finishWizard(input)).toMatchObject({ ok: true });
    expect(names()).toEqual(["profile", "listing", "link"]);
    expect((mocks.steps[0] as unknown[])[3]).toMatchObject({
      about: "New words",
      people: [{ memberKey: "kira" }, { memberKey: "tom", name: "Tom", age: 32 }],
    });
    const sent = mocks.call.mock.calls.find((args) => args[1] === "finish_wizard")?.[2];
    expect(sent.p_household.partners).toEqual([{ name: "Tom", genders: ["Man"], age: 32 }]);
  });

  it("is never linked before the member said who of them they are", async () => {
    expect(await finishWizard(input)).toMatchObject({ ok: false, code: "space_owner" });
    expect(mocks.steps).toEqual([]);
  });

  it("is written to the member's own account when that account had none", async () => {
    mocks.existing = null;
    expect(await finishWizard(input)).toMatchObject({ ok: true });
    expect(names()).toEqual(["new profile", "link"]);
  });
});

// Leaving, and deleting everything (issue #333).
/** The server's answers by operation; a string is a refusal with that code. */
const server = (answers: Record<string, object | string>) =>
  mocks.invoke.mockImplementation(
    async (_name: string, { body }: { body: { operation: string } }) => {
      const answer = answers[body.operation];
      mocks.steps.push([`server ${body.operation}`]);
      if (typeof answer === "object") return { data: { ok: true, ...answer }, error: null };
      const reply = answer ? { code: answer, error: `The server says ${answer}.` } : {};
      return {
        data: null,
        error: { context: Response.json(reply, { status: answer ? 409 : 503 }) },
      };
    },
  );
/** Everything the database is asked, and whose profile it is. */
const member = (joined: number, more: Record<string, unknown> = {}) =>
  mocks.call.mockImplementation(async (_rpc: unknown, fn: string) => {
    if (fn === "browse_view")
      return {
        state: {
          households: [
            { id: "hh", people: Array.from({ length: joined }, () => ({ joined: true })) },
          ],
          listings: [],
          likes: [],
        },
        me: { person_id: "p_me", household_id: joined ? "hh" : null },
      };
    mocks.steps.push([fn]);
    if (more[fn] instanceof Error) throw more[fn];
    return more[fn] ?? true;
  });
const own = {
  account: "own",
  alone: true,
  waiting: 0,
  did: DID,
  readers: ["backup"],
  ownSpaces: ["at:space/intimate"],
};
const managed = {
  account: "managed",
  alone: true,
  waiting: 0,
  home: "Test Home",
  email: "kira@example.invalid",
  elsewhere: false,
  reason: null,
};
const stillHere =
  "Cherishly could not finish this. Your login is still here, so you can do it again.";

describe("before leaving", () => {
  it("names the home and the address the code goes to, for an account the app keeps", async () => {
    server({ "leave-look": managed });
    expect(await lookAtLeaving(true)).toEqual({
      ok: true,
      look: {
        own: null,
        home: "Test Home",
        email: "kira@example.invalid",
        elsewhere: false,
        reason: null,
      },
    });
    for (const account of [null, "someone_else"]) {
      server({ "leave-look": { account, alone: true, waiting: 0 } });
      expect(await lookAtLeaving(true)).toMatchObject({ look: { reason: "no_own_account" } });
    }
  });

  it("names the home of an own account, by the name the app knows or by its address", async () => {
    server({ "leave-look": own });
    const account = { did: DID, state: "own" };
    expect(await lookAtLeaving(true)).toEqual({
      ok: true,
      look: { own: account, home: "Public Home", email: null, elsewhere: true, reason: null },
    });
    mocks.home = "https://another.example";
    expect(await lookAtLeaving(true)).toMatchObject({ look: { home: "another.example" } });
    mocks.shut = true;
    expect(await lookAtLeaving(true)).toMatchObject({
      look: { own: account, home: null, reason: "no_permission" },
    });
  });

  it("has the messages written that are missing, and only for somebody who wants to leave", async () => {
    server({ "leave-look": { ...managed, waiting: 2, reason: "copies_waiting" } });
    expect(await lookAtLeaving(false)).toMatchObject({ look: { reason: "copies_waiting" } });
    expect(mocks.copy).not.toHaveBeenCalled();
    await lookAtLeaving(true);
    expect(mocks.copy).toHaveBeenCalledOnce();
    server({ "leave-look": { ...own, waiting: 1 } });
    expect(await lookAtLeaving(true)).toMatchObject({ look: { reason: "copies_waiting" } });
  });

  it("asks again when the look itself found out that they chose their own password", async () => {
    let asked = 0;
    mocks.invoke.mockImplementation(async () =>
      asked++
        ? { data: { ok: true, ...own, account: "own_password", home: "Test Home" }, error: null }
        : {
            data: null,
            error: { context: Response.json({ code: "own_password", error: "" }, { status: 409 }) },
          },
    );
    mocks.shut = true;
    expect(await lookAtLeaving(true)).toMatchObject({
      look: { own: { state: "own_password" }, home: "Test Home", reason: "no_permission" },
    });
  });
});

describe("leaving", () => {
  it("ends the login only after the home has been told, for an account the app keeps", async () => {
    server({ "leave-look": managed, leave: { did: DID } });
    member(1);
    expect(await leaveCherishly("hh")).toEqual({ ok: true });
    expect(names()).toEqual(["server leave-look", "server leave", "picture", "leave_cherishly"]);
  });

  it("takes the app and its backup out of an own account, and leaves profile and chats there", async () => {
    server({ "leave-look": own, leave: { did: DID, copyLeft: false } });
    member(1);
    expect(await leaveCherishly("hh")).toEqual({ ok: true });
    expect(names()).toEqual([
      "server leave-look",
      "chat readers",
      "sharing",
      "intimate",
      "server leave",
      "picture",
      "leave_cherishly",
      "permission",
    ]);
    expect(mocks.steps[1]).toEqual(["chat readers", expect.anything(), ["backup"]]);
    expect((mocks.steps[2] as unknown[])[2]).toEqual([US, "backup"]);
  });

  it("stops with the login still there, whatever fails", async () => {
    const ends = () => names().filter((name) => name === "leave_cherishly" || name === "picture");
    member(1);
    server({ "leave-look": managed, leave: "no_email" });
    expect(await leaveCherishly("hh")).toEqual({
      ok: false,
      code: "no_email",
      error: "The server says no_email. Your login is still here.",
    });
    server({ "leave-look": managed });
    expect(await leaveCherishly("hh")).toMatchObject({ ok: false, error: stillHere });
    server({ "leave-look": { ...own, waiting: 1 } });
    expect(await leaveCherishly("hh")).toMatchObject({ ok: false, code: "copies_waiting" });
    server({ "leave-look": own, leave: { copyLeft: true } });
    expect(await leaveCherishly("hh")).toMatchObject({ ok: false, code: "backup_left" });
    mocks.shut = true;
    expect(await leaveCherishly("hh")).toMatchObject({ ok: false, code: "no_permission" });
    expect(ends()).toEqual([]);
    // a message came in at the last moment
    mocks.shut = false;
    server({ "leave-look": managed, leave: { did: DID } });
    member(1, {
      leave_cherishly: new ProtocolError(
        "copies_waiting",
        "Some of your messages are not in your own account yet.",
      ),
    });
    expect(await leaveCherishly("hh")).toEqual({
      ok: false,
      code: "copies_waiting",
      error:
        "Some of your messages are not in your own account yet. Your login is still here. Try again in a minute.",
    });
  });
});

describe("deleting everything", () => {
  it("starts with the chats in an own account, and ends with the login", async () => {
    server({
      "leave-look": own,
      "delete-everything": {},
    });
    member(1);
    expect(await deleteAccount("hh")).toEqual({ ok: true });
    expect(names()).toEqual([
      "server leave-look",
      "hold_my_chat_copies",
      "chats",
      "chat readers",
      "sharing",
      "intimate",
      "own profile",
      "server delete-everything",
      "permission",
    ]);
    expect(mocks.call).toHaveBeenCalledWith(expect.any(Function), "hold_my_chat_copies", {
      p_household_id: "hh",
    });
    expect(mocks.invoke).toHaveBeenLastCalledWith("odp-managed", {
      body: {
        operation: "delete-everything",
        householdId: "hh",
        personId: "p_me",
        clearedOwnDid: DID,
      },
    });
  });

  it("stops before changing an own home if the database refuses the solo deletion", async () => {
    server({ "leave-look": own });
    member(1, {
      hold_my_chat_copies: new ProtocolError("profile_changed", "Your profile changed."),
    });
    expect(await deleteAccount("hh")).toMatchObject({ ok: false, code: "profile_changed" });
    expect(names()).toEqual(["server leave-look", "hold_my_chat_copies"]);
  });

  it("asks for the permission again when it is an older one, before anything is gone", async () => {
    server({ "leave-look": own, "delete-everything": {} });
    member(1);
    mocks.fails = { chats: 403 };
    expect(await deleteAccount("hh")).toEqual({
      ok: false,
      code: "no_permission",
      error: "Cherishly needs your permission on this device first.",
    });
    expect(names()).toEqual(["server leave-look", "hold_my_chat_copies"]);
  });

  it("never says it is done when a step failed, and goes on when asked again", async () => {
    for (const failing of ["chat readers", "sharing", "intimate", "own profile"]) {
      mocks.steps = [];
      server({ "leave-look": own, "delete-everything": {} });
      member(1);
      mocks.fails = { [failing]: 502 };
      expect(await deleteAccount("hh")).toMatchObject({ ok: false, error: stillHere });
      expect(names()).not.toContain("server delete-everything");
      mocks.fails = {};
      expect(await deleteAccount("hh")).toEqual({ ok: true });
    }
    member(1, { hold_my_chat_copies: false });
    expect(await deleteAccount("hh")).toMatchObject({ ok: false, code: "try_again" });
  });

  it("leaves everything at the home to the server when the app keeps the account", async () => {
    server({ "leave-look": managed, "delete-everything": {} });
    member(1);
    expect(await deleteAccount("hh")).toEqual({ ok: true });
    expect(names()).toEqual(["server leave-look", "server delete-everything"]);
    server({ "leave-look": managed, "delete-everything": "backup_left" });
    expect(await deleteAccount("hh")).toMatchObject({ ok: false, code: "backup_left" });
  });

  it("does not claim the login survives a lost server response", async () => {
    server({ "leave-look": managed });
    member(1);
    expect(await deleteAccount("hh")).toEqual({
      ok: false,
      code: "space_partial",
      error: "Cherishly could not confirm that your account was deleted. Try signing in again to check.",
    });
    expect(names()).toEqual(["server leave-look", "server delete-everything"]);
  });

  it("takes only this app out of an own account when others stay in the profile", async () => {
    server({ "intimate-retire": { ownSpaces: ["at:space/intimate"] } });
    member(2);
    expect(await deleteAccount("hh")).toEqual({
      ok: true,
      warning:
        "Your Cherishly account is deleted. Your profile stays in your own dating account, and Cherishly no longer shows it.",
    });
    expect(names()).toEqual([
      "server intimate-retire",
      "our listing",
      "intimate",
      "sharing",
      "delete_my_account",
    ]);
    mocks.shut = true;
    expect(await deleteAccount("hh")).toMatchObject({
      ok: true,
      warning: expect.stringContaining("could not take itself off the list of apps"),
    });
  });

  it("asks the home nothing for a login without a profile", async () => {
    server({ retire: { did: null } });
    member(0);
    expect(await deleteAccount(null)).toEqual({ ok: true });
    expect(names()).toEqual(["server retire", "delete_my_account"]);
  });
});
