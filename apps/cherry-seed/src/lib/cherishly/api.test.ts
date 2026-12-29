import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { createBrowseState } from "@/protocol/demo-data";
import { DemoProvider, useDemo } from "@/state/demo";
import { ProtocolError } from "@/protocol/rules";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { State } from "@/protocol/types";

const mocks = vi.hoisted(() => ({
  lab: true,
  call: vi.fn(),
  restoreSpace: vi.fn(),
  readOwnerMedia: vi.fn(),
  invoke: vi.fn(),
  authSignUp: vi.fn(),
  resend: vi.fn(),
  signInWithOtp: vi.fn(),
  verifyOtp: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  getSession: vi.fn(),
  updateUser: vi.fn(),
  setRecoverySession: vi.fn(),
  updateRecoveryUser: vi.fn(),
  disposeRecovery: vi.fn(),
}));

vi.mock("./client", () => ({
  anonClient: () => ({
    auth: {
      setSession: mocks.setRecoverySession,
      updateUser: mocks.updateRecoveryUser,
      dispose: mocks.disposeRecovery,
    },
  }),
  db: () => ({
    functions: { invoke: mocks.invoke },
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
      signUp: mocks.authSignUp,
      resend: mocks.resend,
      signInWithOtp: mocks.signInWithOtp,
      verifyOtp: mocks.verifyOtp,
      resetPasswordForEmail: mocks.resetPasswordForEmail,
      getSession: mocks.getSession,
      updateUser: mocks.updateUser,
    },
  }),
}));
vi.mock("./rpc", async (original) => ({
  ...(await original<typeof import("./rpc")>()),
  call: mocks.call,
}));
vi.mock("@/lib/open-dating/auth", () => ({
  get LAB_ENABLED() {
    return mocks.lab;
  },
  restoreSpace: mocks.restoreSpace,
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.call,
  useRouterState: () => "/browse",
}));
vi.mock("@/lib/open-dating/bridge", () => ({
  validTiming: () => true,
  // stands in for the real overlay: the words of the Space record replace the household's `about`
  overlayOwnSpaceProfile: (
    state: State,
    me: { person_id: string },
    profile: { about?: unknown } | null,
  ) =>
    typeof profile?.about === "string"
      ? {
          ...state,
          households: state.households.map((h) =>
            h.people.some((p) => p.id === me.person_id)
              ? { ...h, about: profile.about as string }
              : h,
          ),
        }
      : state,
}));
vi.mock("@/lib/open-dating/app-id", () => ({ fetchAppId: () => Promise.resolve("cherishly") }));
vi.mock("@/lib/open-dating/owner-media", () => ({ readOwnerMedia: mocks.readOwnerMedia }));

import { TERMS_VERSION } from "@/lib/legal";
import {
  blockHousehold,
  finishSignUp,
  invalidateSpaceIndex,
  loadBrowse,
  requestPasswordReset,
  reportHousehold,
  requestSignInCode,
  resendConfirmation,
  runAction,
  sendMessage,
  setNewPassword,
  signUp,
  verifySignInCode,
} from "./api";
import { nextFromSegment } from "@/lib/auth-next";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.lab = true;
  mocks.invoke.mockResolvedValue({ data: null, error: null });
});

describe("the first profile paint and signed-in samples", () => {
  it("shows only the owner and allowlisted samples before Space reads, then keeps samples without rereading them", async () => {
    const own = { id: "hh_own", example: false, people: [{ id: "p_own" }] };
    const stranger = { id: "hh_stranger", example: false, people: [{ id: "p_other" }] };
    const sample = { id: "hh_odp_sample_01", example: true, people: [{ id: "p_sample" }] };
    const browse = {
      state: {
        version: 2,
        households: [own, stranger, sample],
        listings: [
          { id: "li_own", household_id: own.id, status: "on", when: { kind: "open" } },
          { id: "li_stranger", household_id: stranger.id, status: "on", when: { kind: "open" } },
          { id: "li_sample", household_id: sample.id, status: "on", when: { kind: "open" } },
        ],
        likes: [],
        mandates: [],
        activity: [],
        script: {},
      },
      me: { person_id: "p_own", household_id: own.id },
      odp_sample_ids: [sample.id],
      odp_links: [{ household_id: sample.id, did: "did:web:demo-01.pds.opendatingprotocol.com" }],
    };
    mocks.call.mockResolvedValue(browse);
    let release!: (connection: unknown) => void;
    mocks.restoreSpace.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const early = vi.fn();

    const loading = loadBrowse(early);
    await vi.waitFor(() => expect(early).toHaveBeenCalledOnce());
    expect(early.mock.calls[0]![0].households.map((h: { id: string }) => h.id)).toEqual([
      sample.id,
      own.id,
    ]);
    expect(early.mock.calls[0]![0].listings.map((l: { id: string }) => l.id)).toEqual([
      "li_sample",
      "li_own",
    ]);
    const earlyState = early.mock.calls[0]![0] as State;
    expect(earlyState.households.find((h) => h.id === sample.id)?.picture).toBe(
      "/images/people/sam-alex.webp",
    );

    const getRecord = vi.fn(() => {
      throw new Error("A sample must not be read here");
    });
    release({ did: "did:example:own", reader: async () => ({ getRecord }) });
    const full = await loading;
    expect(full.ok).toBe(true);
    if (!full.ok) return;
    expect(full.state.households.map((h) => h.id)).toEqual([own.id, sample.id]);
    expect(full.state.listings.map((l) => l.id)).toEqual(["li_own", "li_sample"]);
    expect(
      full.state.households.find((h) => h.id === sample.id)?.sample_media?.images[0]?.url,
    ).toBe("/images/people/sam-alex.webp");
    expect(getRecord).not.toHaveBeenCalled();
  });

  it("puts the instance's app_choices on the state, and fails the read when they cannot be read", async () => {
    const browse = {
      state: {
        version: 2,
        households: [],
        listings: [],
        likes: [],
        mandates: [],
        activity: [],
        script: {},
      },
      me: null,
    };
    const choices = {
      purpose: "walking",
      open_to: ["friendship"],
      purpose_word: "walking partner",
    };
    mocks.restoreSpace.mockResolvedValue(null);
    mocks.call.mockImplementation(async (_rpc, fn) => (fn === "app_choices" ? choices : browse));
    const read = await loadBrowse();
    expect(read.ok && read.state.choices).toEqual(choices);

    mocks.call.mockImplementation(async (_rpc, fn) => {
      if (fn === "app_choices") throw new Error("down");
      return browse;
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await loadBrowse()).ok).toBe(false);
  });

  it("reads the browse as today when the database has no app_choices function yet", async () => {
    const browse = {
      state: {
        version: 2,
        households: [],
        listings: [],
        likes: [],
        mandates: [],
        activity: [],
        script: {},
      },
      me: null,
    };
    mocks.restoreSpace.mockResolvedValue(null);
    mocks.call.mockImplementation(async (_rpc, fn) => {
      if (fn === "app_choices") throw new ProtocolError("function_missing", "missing");
      return browse;
    });
    const read = await loadBrowse();
    expect(read.ok).toBe(true);
    expect(read.ok && read.state.choices).toBeUndefined();
  });

  it("uses a viewer-filtered owner projection without fetching its private record in the browser", async () => {
    const member = {
      id: "hh_actual",
      example: false,
      people: [{ id: "p_owned", tags: ["chess"] }],
    };
    const stranger = { id: "hh_hidden", example: false, people: [{ id: "p_hidden" }] };
    const me = { person_id: "p_viewer", household_id: null };
    const space = "at:space/did:example:owner/com.opendatingprotocol.datingSpace/profile";
    mocks.call.mockResolvedValue({
      state: {
        version: 2,
        households: [member, stranger],
        listings: [member, stranger].map((h) => ({
          id: h.id,
          household_id: h.id,
          status: "on",
          when: { kind: "open" },
        })),
        likes: [],
        mandates: [],
        activity: [],
        script: {},
      },
      me,
      odp_links: [{ household_id: member.id, did: "did:example:owner", space_uri: space }],
    });
    const reader = vi.fn(() => {
      throw new Error("Owned profile records use the authorized server projection");
    });
    mocks.restoreSpace.mockResolvedValue({ did: "did:example:viewer", reader });
    const result = await loadBrowse();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.households).toMatchObject([
      { id: member.id, odp_owner_space: space, people: [{ tags: ["chess"] }] },
    ]);
    expect(result.state.listings.map((l) => l.household_id)).toEqual([member.id]);
    expect(reader).not.toHaveBeenCalled();
    expect(mocks.readOwnerMedia).not.toHaveBeenCalled();
  });

  it("never writes a listing in from a Space record for a household the server sent without one", async () => {
    // A like names this household, but its listing no longer shows in Browse, so none is sent.
    const shared = { id: "hh_shared", people: [{ id: "p_shared" }] };
    const profileUri =
      "at:space/did:plc:owner/com.opendatingprotocol.datingSpace/main/did:plc:shared/com.opendatingprotocol.profile/self";
    const listingUri =
      "at:space/did:plc:owner/com.opendatingprotocol.datingSpace/main/did:plc:shared/com.opendatingprotocol.listing/self";
    mocks.lab = false;
    mocks.call.mockResolvedValue({
      state: { ...createBrowseState(new Date()), households: [shared], listings: [] },
      me: { person_id: "p_viewer", household_id: null },
      odp_links: [
        {
          household_id: shared.id,
          did: "did:plc:shared",
          profile_uri: profileUri,
          listing_uri: listingUri,
        },
      ],
    });
    const getRecord = vi.fn(async (_did, collection) =>
      collection === "com.opendatingprotocol.profile"
        ? { $type: collection }
        : {
            $type: collection,
            status: "on",
            profile: profileUri,
            createdBy: "https://cherishly.love",
            timing: { kind: "open" },
          },
    );
    mocks.restoreSpace.mockResolvedValue({
      did: "did:plc:viewer",
      reader: vi.fn().mockResolvedValue({ getRecord }),
      delegationToken: async () => "fixture",
    });
    mocks.invoke.mockImplementation(async () => ({ data: { ok: true }, error: null }));
    invalidateSpaceIndex();
    const result = await loadBrowse();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.listings).toEqual([]);
    expect(getRecord).not.toHaveBeenCalled();
  });

  it.each([
    ["another member", "hh_viewer", false],
    ["the profile's own people", "hh_shared", true],
  ] as const)(
    "shows a picture read straight from the shared Space only to the profile's own people (%s)",
    async (_who, viewerHousehold, shown) => {
      const shared = {
        id: "hh_shared",
        about: "Words the server projected",
        people: [{ id: "p_shared" }],
      };
      const profileUri =
        "at:space/did:plc:owner/com.opendatingprotocol.datingSpace/main/did:plc:shared/com.opendatingprotocol.profile/self";
      const listingUri =
        "at:space/did:plc:owner/com.opendatingprotocol.datingSpace/main/did:plc:shared/com.opendatingprotocol.listing/self";
      mocks.lab = false;
      mocks.call.mockResolvedValue({
        state: {
          ...createBrowseState(new Date()),
          households: [shared],
          listings: [
            { id: "li_shared", household_id: shared.id, status: "on", when: { kind: "open" } },
          ],
        },
        me: { person_id: "p_viewer", household_id: viewerHousehold },
        odp_links: [
          {
            household_id: shared.id,
            did: "did:plc:shared",
            profile_uri: profileUri,
            listing_uri: listingUri,
          },
        ],
      });
      const getRecord = vi.fn(async (_did, collection) =>
        collection === "com.opendatingprotocol.profile"
          ? {
              $type: collection,
              about: "Words from the shared Space",
              people: [{ memberKey: "k1", name: "Shared" }],
              images: [
                { image: { ref: { $link: "bafkreishared" }, mimeType: "image/png", size: 10 } },
              ],
            }
          : {
              $type: collection,
              status: "on",
              profile: profileUri,
              createdBy: "https://cherishly.love",
              timing: { kind: "open" },
            },
      );
      const getBlob = vi.fn(async () => new Blob(["x"], { type: "image/png" }));
      mocks.restoreSpace.mockResolvedValue({
        did: "did:plc:viewer",
        reader: vi.fn().mockResolvedValue({ getRecord, getBlob }),
        delegationToken: async () => "fixture",
      });
      mocks.invoke.mockImplementation(async () => ({ data: { ok: true }, error: null }));
      URL.createObjectURL = vi.fn(() => "blob:shared");
      invalidateSpaceIndex();
      const result = await loadBrowse();
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const household = result.state.households.find((h) => h.id === shared.id);
      // another member never reads the shared Space: its words are not checked, so only what the
      // server projected is shown
      expect(household).toBeDefined();
      expect(getRecord).toHaveBeenCalledTimes(shown ? 2 : 0);
      expect((household as { about?: string }).about).toBe(
        shown ? "Words from the shared Space" : "Words the server projected",
      );
      expect(household?.odp_did).toBe(shown ? "did:plc:shared" : undefined);
      expect(getBlob).toHaveBeenCalledTimes(shown ? 1 : 0);
      expect(household?.picture || "").toBe(shown ? "blob:shared" : "");
      expect(household?.picture_kind ?? "none").toBe(shown ? "photo" : "none");
    },
  );

  it("a failed read of the member's own Space is reported but does not hide other members' profiles", async () => {
    const shared = { id: "hh_shared", people: [{ id: "p_shared" }] };
    const other = { id: "hh_other", people: [{ id: "p_other" }] };
    const profileUri =
      "at:space/did:plc:owner/com.opendatingprotocol.datingSpace/main/did:plc:shared/com.opendatingprotocol.profile/self";
    const listingUri = profileUri.replace("profile/self", "listing/self");
    mocks.lab = true;
    mocks.call.mockResolvedValue({
      state: {
        ...createBrowseState(new Date()),
        households: [shared, other],
        listings: [
          { id: "li_shared", household_id: shared.id, status: "on", when: { kind: "open" } },
          { id: "li_other", household_id: other.id, status: "on", when: { kind: "open" } },
        ],
      },
      me: { person_id: "p_shared", household_id: shared.id },
      odp_links: [
        {
          household_id: shared.id,
          did: "did:plc:shared",
          profile_uri: profileUri,
          listing_uri: listingUri,
        },
        {
          household_id: other.id,
          did: "did:plc:other",
          profile_uri: profileUri,
          listing_uri: listingUri,
        },
      ],
    });
    mocks.restoreSpace.mockResolvedValue({
      did: "did:plc:viewer",
      reader: vi.fn().mockRejectedValue(new Error("grant unavailable")),
      delegationToken: async () => "fixture",
    });
    invalidateSpaceIndex();
    const result = await loadBrowse();
    expect(result).toMatchObject({ ok: false, code: "space_read" });
    // the other member's profile, which needs no browser read, stays on the board
    const ids = (result as { partial?: { state: State } }).partial?.state.households.map(
      (h) => h.id,
    );
    expect(ids).toContain(other.id);
  });

  it.each(["writer scan"] as string[])(
    "preserves a verified Browse board and retries a failed shared %s",
    async (failure) => {
      const owner = { id: "hh_owner", people: [{ id: "p_owner" }] };
      const shared = { id: "hh_shared", people: [{ id: "p_shared" }] };
      const me = { person_id: "p_viewer", household_id: null };
      const profileUri =
        "at:space/did:plc:owner/com.opendatingprotocol.datingSpace/main/did:plc:shared/com.opendatingprotocol.profile/self";
      const listingUri =
        "at:space/did:plc:owner/com.opendatingprotocol.datingSpace/main/did:plc:shared/com.opendatingprotocol.listing/self";
      mocks.lab = failure === "grant";
      mocks.call.mockResolvedValue({
        // the server hands over the shared household's listing, as it does for a profile Browse shows
        state: {
          ...createBrowseState(new Date()),
          households: [owner, shared],
          listings: [
            { id: "li_shared", household_id: shared.id, status: "on", when: { kind: "open" } },
          ],
        },
        me,
        odp_links: [
          {
            household_id: owner.id,
            did: "did:plc:owner",
            space_uri: "at:space/did:plc:owner/com.opendatingprotocol.datingSpace/profile",
          },
          {
            household_id: shared.id,
            did: "did:plc:shared",
            profile_uri: profileUri,
            listing_uri: listingUri,
          },
        ],
      });
      const getRecord = vi.fn(async (_did, collection) =>
        collection === "com.opendatingprotocol.profile"
          ? { $type: collection }
          : {
              $type: collection,
              status: "on",
              profile: profileUri,
              createdBy: "https://cherishly.love",
              timing: { kind: "open" },
            },
      );
      const reader = vi.fn().mockResolvedValue({ getRecord });
      mocks.restoreSpace.mockResolvedValue({
        did: "did:plc:viewer",
        reader,
        delegationToken: async () => "fixture",
      });
      const setOutage = () => {
        if (failure === "grant") reader.mockRejectedValueOnce(new Error("grant unavailable"));
        else
          mocks.invoke.mockResolvedValueOnce({
            data: null,
            error: new Error("writer scan unavailable"),
          });
      };
      mocks.invoke.mockImplementation(async (_name, { body }) => ({
        data: body.operation === "sync" ? { ok: true } : null,
        error: null,
      }));
      invalidateSpaceIndex();
      setOutage();
      const preview = vi.fn();
      expect(await loadBrowse(preview)).toMatchObject({
        ok: false,
        code: "space_read",
        partial: { me, state: { households: [expect.objectContaining({ id: owner.id })] } },
      });
      expect(preview).toHaveBeenLastCalledWith(
        expect.objectContaining({ households: [expect.objectContaining({ id: owner.id })] }),
        me,
        false,
      );

      const wrapper = ({ children }: { children: ReactNode }) =>
        createElement(DemoProvider, null, children);
      setOutage();
      const { result } = renderHook(useDemo, { wrapper });
      const householdIds = () => result.current.state?.households.map(({ id }) => id);
      await vi.waitFor(() => expect(householdIds()).toEqual([owner.id]));
      expect(result.current.profileCurrent).toBe(false);
      expect(result.current.error).toBeTruthy();

      await act(() => result.current.reload());
      expect(householdIds()).toEqual([owner.id, shared.id]);
      expect(result.current.profileCurrent).toBe(true);
      const verifiedBoard = result.current.state;

      invalidateSpaceIndex();
      reader.mockClear();
      mocks.invoke.mockClear();
      setOutage();
      await act(() => result.current.reload());
      expect(result.current.state).toBe(verifiedBoard);
      expect(result.current.profileCurrent).toBe(true);
      expect(result.current.error).toBeNull();

      await act(() => result.current.reload());
      expect(householdIds()).toEqual([owner.id, shared.id]);
      expect(result.current.profileCurrent).toBe(true);
      const attempts =
        failure === "grant"
          ? reader.mock.calls.length
          : mocks.invoke.mock.calls.filter(([, { body }]) => body.operation === "sync").length;
      expect(attempts).toBe(2);
    },
  );

  it("takes only current, scoped intimate tags and preserves ordinary Browse when a check fails", async () => {
    const own = {
      id: "hh_own",
      example: false,
      // a member of this test's own: the answers for one are kept for minutes
      people: [{ id: "p_tagged", intimate_tags: ["switch"] }],
    };
    const peers = Array.from({ length: 13 }, (_, index) => ({
      id: `hh_peer_${index}`,
      example: false,
      people: [{ id: `p_peer_${index}`, intimate_tags: ["switch"], tags: ["chess"] }],
    }));
    const sample = {
      id: "hh_odp_sample_01",
      example: true,
      people: [{ id: "p_sample", intimate_tags: ["switch"] }],
    };
    const hidden = {
      id: "hh_hidden",
      example: false,
      people: [{ id: "p_hidden", intimate_tags: ["switch"] }],
    };
    const records = [own, ...peers, sample, hidden];
    mocks.call.mockResolvedValue({
      state: {
        version: 2,
        households: records,
        listings: records.map((h) => ({
          id: h.id,
          household_id: h.id,
          status: "on",
          when: { kind: "open" },
        })),
        likes: [],
        mandates: [],
        activity: [],
        script: {},
      },
      me: { person_id: "p_tagged", household_id: own.id },
      odp_sample_ids: [sample.id],
      odp_links: peers.map((h) => ({
        household_id: h.id,
        did: `did:example:${h.id}`,
        space_uri: `space:${h.id}`,
      })),
    });
    mocks.restoreSpace.mockResolvedValue(null);
    mocks.invoke.mockImplementation(async (_name, { body }) => {
      if (body.operation === "intimate-settings")
        return {
          data: {
            ok: true,
            apps: [{ id: "cherishly", name: "Cherishly" }],
            settings: {
              tags: ["dominant"],
              show: true,
              visibility: "matches",
              appIds: ["cherishly"],
            },
          },
          error: null,
        };
      if (body.personIds.includes("p_peer_12")) throw new Error("View check unavailable");
      return {
        data: {
          ok: true,
          tagsByPerson: {
            p_peer_1: ["submissive", "submissive", "chess", 17, "not-a-tag"],
            p_peer_12: ["switch"],
            p_sample: ["switch"],
            p_hidden: ["switch"],
          },
        },
        error: null,
      };
    });

    const onEarly = vi.fn();
    const result = await loadBrowse(onEarly);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const [state] of onEarly.mock.calls) {
      expect(state.households.flatMap((h: { people: unknown[] }) => h.people)).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ intimate_tags: expect.any(Array) })]),
      );
    }
    const requests = mocks.invoke.mock.calls
      .map(([, options]) => options.body)
      .filter((body) => body.operation === "intimate-view");
    expect(requests.map(({ personIds }) => personIds.length)).toEqual([12, 1]);
    expect(requests.flatMap(({ personIds }) => personIds)).not.toContain("p_hidden");
    expect(
      result.state.households.flatMap((h) => h.people).filter((p) => p.intimate_tags),
    ).toMatchObject([
      { id: "p_tagged", intimate_tags: ["dominant"] },
      { id: "p_peer_1", intimate_tags: ["submissive"] },
    ]);
    expect(result.state.households.find((h) => h.id === "hh_peer_12")?.people[0]?.tags).toEqual([
      "chess",
    ]);
  });
});

describe("copying chats into people's own accounts", () => {
  const copies = () =>
    mocks.invoke.mock.calls.filter(([, options]) => options.body.operation === "copy-chats").length;
  beforeEach(() => {
    mocks.lab = false;
    // a server that never answers
    mocks.invoke.mockReturnValue(new Promise(() => {}));
    mocks.call.mockResolvedValue({ id: "m1" });
  });

  it("is asked for after sending, and sending does not wait for it", async () => {
    expect(await sendMessage("c1", "Hi")).toEqual({ ok: true, message: { id: "m1" } });
    expect(copies()).toBe(1);
  });

  it("is asked for when a chat opens or is blocked, and for nothing else", async () => {
    await runAction({ type: "answerLike", like_id: "k1", answer: "yes" });
    await blockHousehold("h1");
    const report = { household_id: "h1", reason: "Rude", kind: "rude" } as unknown as Parameters<
      typeof reportHousehold
    >[0];
    await reportHousehold({ ...report, block: true });
    expect(copies()).toBe(3);
    await reportHousehold({ ...report, block: false });
    await runAction({ type: "withdrawLike", like_id: "k1" });
    mocks.call.mockRejectedValue(new ProtocolError("not_found", "No such chat"));
    expect((await sendMessage("c1", "Hi")).ok).toBe(false);
    expect(copies()).toBe(3);
  });
});

describe("saving a new password after recovery", () => {
  const credentials = { access_token: "recovery-access", refresh_token: "recovery-refresh" };
  const confirmedSession = { ...credentials, user: { id: "confirmed-login" } };

  it("binds the write to the recovery session when another tab switches accounts", async () => {
    mocks.getSession.mockResolvedValue({ data: { session: confirmedSession } });
    mocks.setRecoverySession.mockImplementation(async () => {
      mocks.getSession.mockResolvedValue({ data: { session: { user: { id: "other-login" } } } });
      return { data: { session: confirmedSession } };
    });
    mocks.updateRecoveryUser.mockResolvedValue({ error: null });
    expect(await setNewPassword("river kettle purple", "confirmed-login")).toEqual({ ok: true });
    expect(mocks.setRecoverySession).toHaveBeenCalledWith(credentials);
    expect(mocks.updateRecoveryUser).toHaveBeenCalledWith({ password: "river kettle purple" });
    expect(mocks.updateUser).not.toHaveBeenCalled();
    expect(mocks.disposeRecovery).toHaveBeenCalledOnce();
  });

  it("leaves passwords alone when the browser has switched accounts", async () => {
    mocks.getSession.mockResolvedValue({ data: { session: { user: { id: "other-login" } } } });
    expect(await setNewPassword("river kettle purple", "confirmed-login")).toMatchObject({
      ok: false,
      code: "recovery_ended",
    });
    expect(mocks.updateUser).not.toHaveBeenCalled();
    expect(mocks.setRecoverySession).not.toHaveBeenCalled();
    expect(mocks.updateRecoveryUser).not.toHaveBeenCalled();
  });
});

describe("the sign-up metadata", () => {
  const form = {
    email: "A@b.co",
    password: "password123",
    name: "Ada",
    birth_date: "1996-03-14",
    consent: true,
  };
  const sentData = () => mocks.authSignUp.mock.calls[0]![0].options.data;

  it("carries the extra data and the partner invite under their own keys", async () => {
    mocks.authSignUp.mockResolvedValue({ data: { user: { identities: [{}] } }, error: null });
    await signUp(form, "tok", { extra_key: "code22" });
    expect(sentData()).toMatchObject({ invite_token: "tok", extra_key: "code22" });
  });

  it("leaves the optional keys out when none is given", async () => {
    mocks.authSignUp.mockResolvedValue({ data: { user: { identities: [{}] } }, error: null });
    await signUp(form);
    expect(sentData()).not.toHaveProperty("extra_key");
    expect(sentData()).not.toHaveProperty("invite_token");
  });
});

describe("signing up", () => {
  it("sends the version of the terms being accepted", async () => {
    mocks.authSignUp.mockResolvedValue({ data: { user: { identities: [{}] } }, error: null });
    await signUp({
      name: "Ann",
      birth_date: "1996-03-14",
      consent: true,
      email: "a@b.c",
      password: "pw",
    } as Parameters<typeof signUp>[0]);
    expect(mocks.authSignUp.mock.calls[0]?.[0].options.data.terms).toBe(TERMS_VERSION);
    expect(TERMS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("the confirmation link of a sign-up that began on another page", () => {
  const form = {
    email: "a@b.co",
    password: "password123",
    name: "Ada",
    birth_date: "1996-03-14",
    consent: true,
  };
  const KEEP = "/together/r#2a1b&keep=2a1bc&roles=leader";
  const redirect = (fn: typeof mocks.authSignUp) =>
    String(fn.mock.calls[0]![0].options.emailRedirectTo);

  it("leads on to that page, carried in its path (the email adds ?token_hash= itself)", async () => {
    mocks.authSignUp.mockResolvedValue({ data: { user: { identities: [{}] } }, error: null });
    await signUp(form, undefined, undefined, undefined, KEEP);
    const to = new URL(redirect(mocks.authSignUp));
    expect(to.origin).toBe(window.location.origin);
    expect(to.search).toBe("");
    expect(to.hash).toBe("");
    expect(to.pathname.startsWith("/auth/confirm/")).toBe(true);
    expect(nextFromSegment(to.pathname.slice("/auth/confirm/".length))).toBe(KEEP);
  });

  it("does the same when the link is sent again", async () => {
    mocks.resend.mockResolvedValue({ error: null });
    await resendConfirmation("a@b.co", undefined, KEEP);
    const to = new URL(String(mocks.resend.mock.calls[0]![0].options.emailRedirectTo));
    expect(nextFromSegment(to.pathname.slice("/auth/confirm/".length))).toBe(KEEP);
  });

  it("is the plain confirmation page without one", async () => {
    mocks.authSignUp.mockResolvedValue({ data: { user: { identities: [{}] } }, error: null });
    await signUp(form);
    expect(redirect(mocks.authSignUp)).toBe(`${window.location.origin}/auth/confirm`);
  });
});

describe("signing in with a code", () => {
  it("asks for a code, creating the account for a new address", async () => {
    mocks.signInWithOtp.mockResolvedValue({ error: null });
    await requestSignInCode(" Pat@Example.com ", "tok");
    expect(mocks.signInWithOtp).toHaveBeenCalledWith({
      email: "pat@example.com",
      options: {
        shouldCreateUser: true,
        emailRedirectTo: `${window.location.origin}/auth/confirm`,
        captchaToken: "tok",
      },
    });
  });

  it("leads a new address's confirmation link on to the page the sign-in began from", async () => {
    mocks.signInWithOtp.mockResolvedValue({ error: null });
    await requestSignInCode("pat@example.com", undefined, "/together/r#2a1b&keep");
    const to = new URL(String(mocks.signInWithOtp.mock.calls[0]![0].options.emailRedirectTo));
    expect(nextFromSegment(to.pathname.slice("/auth/confirm/".length))).toBe(
      "/together/r#2a1b&keep",
    );
  });

  it("strips spaces from the code and refuses anything but six digits without asking Supabase", async () => {
    mocks.verifyOtp.mockResolvedValue({ error: null });
    expect(await verifySignInCode("pat@example.com", "123 456")).toEqual({ ok: true });
    expect(mocks.verifyOtp).toHaveBeenCalledWith({
      email: "pat@example.com",
      token: "123456",
      type: "email",
    });
    mocks.verifyOtp.mockClear();
    const bad = await verifySignInCode("pat@example.com", "12345");
    expect(bad).toMatchObject({ ok: false, error: "The code has 6 digits." });
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });

  it("says one sentence for a wrong or expired code", async () => {
    mocks.verifyOtp.mockResolvedValue({
      error: { status: 403, code: "otp_expired", message: "Token has expired or is invalid" },
    });
    expect(await verifySignInCode("pat@example.com", "123456")).toMatchObject({
      ok: false,
      error: "That code is wrong or has expired.",
    });
  });

  it("finishes sign-up with the date of birth and the terms version, never an age", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    expect(await finishSignUp({ name: " Pat ", birth_date: "1996-03-14", consent: true })).toEqual({
      ok: true,
    });
    expect(mocks.call).toHaveBeenCalledWith(expect.anything(), "finish_sign_up", {
      p_name: "Pat",
      p_birth_date: "1996-03-14",
      p_consent: true,
      p_terms: TERMS_VERSION,
    });
  });
});

describe("every email Supabase sends for the app", () => {
  // An email link's one-time code is taken only on the pages that take email links
  // (takesEmailLink); a link without a redirect falls back to the site's root and is dropped there.
  const MAIL_SENDING = /\.auth\.(signUp|resend|signInWithOtp|resetPasswordForEmail)\(/g;

  it("links to a page that takes email links", async () => {
    const { takesEmailLink } = await vi.importActual<typeof import("./client")>("./client");
    mocks.authSignUp.mockResolvedValue({ data: { user: { identities: [{}] } }, error: null });
    mocks.resend.mockResolvedValue({ error: null });
    mocks.signInWithOtp.mockResolvedValue({ error: null });
    mocks.resetPasswordForEmail.mockResolvedValue({ error: null });
    const form = { email: "a@b.co", password: "password123", name: "Ada" };
    await signUp({ ...form, birth_date: "1996-03-14", consent: true });
    await resendConfirmation("a@b.co");
    await requestSignInCode("a@b.co");
    await requestPasswordReset("a@b.co");
    const links = [
      mocks.authSignUp.mock.calls[0]![0].options.emailRedirectTo,
      mocks.resend.mock.calls[0]![0].options.emailRedirectTo,
      mocks.signInWithOtp.mock.calls[0]![0].options.emailRedirectTo,
      mocks.resetPasswordForEmail.mock.calls[0]![1].redirectTo,
    ].map((link) => new URL(String(link)));
    for (const link of links) {
      expect(link.origin).toBe(window.location.origin);
      expect(takesEmailLink(link.pathname)).toBe(true);
    }
  });

  it("is sent only by the calls checked above, so a new one is checked too", async () => {
    const { readdirSync, readFileSync, statSync } =
      await vi.importActual<typeof import("node:fs")>("node:fs");
    const path = await vi.importActual<typeof import("node:path")>("node:path");
    const src = path.resolve(__dirname, "../..");
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) return files(full);
        return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
      });
    const found = files(src).flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(MAIL_SENDING)].map(
        (m) => `${path.relative(src, file).split(path.sep).join("/")} ${m[1]}`,
      ),
    );
    expect(found.sort()).toEqual([
      "lib/cherishly/api.ts resend",
      "lib/cherishly/api.ts resetPasswordForEmail",
      "lib/cherishly/api.ts signInWithOtp",
      "lib/cherishly/api.ts signUp",
    ]);
  });
});
