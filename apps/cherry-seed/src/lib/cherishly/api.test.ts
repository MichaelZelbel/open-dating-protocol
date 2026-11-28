import { ProtocolError } from "@/protocol/rules";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { State } from "@/protocol/types";

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  restoreSpace: vi.fn(),
  readOwnerMedia: vi.fn(),
  invoke: vi.fn(),
  authSignUp: vi.fn(),
  signInWithOtp: vi.fn(),
  verifyOtp: vi.fn(),
  getUser: vi.fn(),
}));

vi.mock("./client", () => ({ db: () => ({ functions: { invoke: mocks.invoke }, auth: { signUp: mocks.authSignUp, signInWithOtp: mocks.signInWithOtp, verifyOtp: mocks.verifyOtp, getUser: mocks.getUser } }) }));
vi.mock("./rpc", () => ({ call: mocks.call }));
vi.mock("@/lib/open-dating/auth", () => ({ LAB_ENABLED: true, restoreSpace: mocks.restoreSpace }));
vi.mock("@/lib/open-dating/bridge", () => ({ validTiming: () => true }));
vi.mock("@/lib/open-dating/app-id", () => ({ fetchAppId: () => Promise.resolve("cherishly") }));
vi.mock("@/lib/open-dating/owner-media", () => ({ readOwnerMedia: mocks.readOwnerMedia }));

import { TERMS_VERSION } from "@/lib/legal";
import { finishSignUp, loadStreet, requestSignInCode, signUp, verifySignInCode } from "./api";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.invoke.mockResolvedValue({ data: null, error: null });
});

describe("the first profile paint and signed-in samples", () => {
  it("shows only the owner and allowlisted samples before Space reads, then keeps samples without rereading them", async () => {
    const own = { id: "hh_own", example: false, people: [{ id: "p_own" }] };
    const stranger = { id: "hh_stranger", example: false, people: [{ id: "p_other" }] };
    const sample = { id: "hh_odp_sample_01", example: true, people: [{ id: "p_sample" }] };
    const street = {
      state: {
        version: 2,
        households: [own, stranger, sample],
        lights: [
          { id: "li_own", household_id: own.id, status: "on", when: { kind: "open" } },
          { id: "li_stranger", household_id: stranger.id, status: "on", when: { kind: "open" } },
          { id: "li_sample", household_id: sample.id, status: "on", when: { kind: "open" } },
        ],
        knocks: [], mandates: [], activity: [], script: {},
      },
      me: { person_id: "p_own", household_id: own.id },
      odp_sample_ids: [sample.id],
      odp_links: [{ household_id: sample.id, did: "did:web:demo-01.pds.opendatingprotocol.com" }],
    };
    mocks.call.mockResolvedValue(street);
    let release!: (connection: unknown) => void;
    mocks.restoreSpace.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    const early = vi.fn();

    const loading = loadStreet(early);
    await vi.waitFor(() => expect(early).toHaveBeenCalledOnce());
    expect(early.mock.calls[0]![0].households.map((h: { id: string }) => h.id)).toEqual([
      sample.id, own.id,
    ]);
    expect(early.mock.calls[0]![0].lights.map((l: { id: string }) => l.id)).toEqual([
      "li_sample", "li_own",
    ]);
    const earlyState = early.mock.calls[0]![0] as State;
    expect(earlyState.households.find((h) => h.id === sample.id)?.picture).toBe(
      "/images/people/sam-alex.webp",
    );

    const getRecord = vi.fn(() => { throw new Error("A sample must not be read here"); });
    release({ did: "did:example:own", reader: async () => ({ getRecord }) });
    const full = await loading;
    expect(full.ok).toBe(true);
    if (!full.ok) return;
    expect(full.state.households.map((h) => h.id)).toEqual([own.id, sample.id]);
    expect(full.state.lights.map((l) => l.id)).toEqual(["li_own", "li_sample"]);
    expect(full.state.households.find((h) => h.id === sample.id)?.sample_media?.images[0]?.url).toBe(
      "/images/people/sam-alex.webp",
    );
    expect(getRecord).not.toHaveBeenCalled();
  });

  it("puts the instance's app_choices on the state, and fails the read when they cannot be read", async () => {
    const street = { state: { version: 2, households: [], lights: [], knocks: [], mandates: [], activity: [], script: {} }, me: null };
    const choices = { purpose: "walking", open_to: ["friendship"], purpose_word: "walking partner" };
    mocks.restoreSpace.mockResolvedValue(null);
    mocks.call.mockImplementation(async (_rpc, fn) => (fn === "app_choices" ? choices : street));
    const read = await loadStreet();
    expect(read.ok && read.state.choices).toEqual(choices);

    mocks.call.mockImplementation(async (_rpc, fn) => {
      if (fn === "app_choices") throw new Error("down");
      return street;
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await loadStreet()).ok).toBe(false);
  });

  it("reads the street as today when the database has no app_choices function yet", async () => {
    const street = { state: { version: 2, households: [], lights: [], knocks: [], mandates: [], activity: [], script: {} }, me: null };
    mocks.restoreSpace.mockResolvedValue(null);
    mocks.call.mockImplementation(async (_rpc, fn) => {
      if (fn === "app_choices") throw new ProtocolError("function_missing", "missing");
      return street;
    });
    const read = await loadStreet();
    expect(read.ok).toBe(true);
    expect(read.ok && read.state.choices).toBeUndefined();
  });

  it("uses a viewer-filtered owner projection without fetching its private record in the browser", async () => {
    const member = { id: "hh_actual", example: false, people: [{ id: "p_owned", tags: ["chess"] }] };
    const stranger = { id: "hh_hidden", example: false, people: [{ id: "p_hidden" }] };
    const me = { person_id: "p_viewer", household_id: null };
    const space = "at://did:example:owner/space/com.opendatingprotocol.datingSpace/profile";
    mocks.call.mockResolvedValue({
      state: {
        version: 2,
        households: [member, stranger],
        lights: [member, stranger].map((h) => ({ id: h.id, household_id: h.id, status: "on", when: { kind: "open" } })),
        knocks: [], mandates: [], activity: [], script: {},
      },
      me,
      odp_links: [{ household_id: member.id, did: "did:example:owner", space_uri: space }],
    });
    const reader = vi.fn(() => { throw new Error("Owned profile records use the authorized server projection"); });
    mocks.restoreSpace.mockResolvedValue({ did: "did:example:viewer", reader });
    const result = await loadStreet();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.households).toMatchObject([{ id: member.id, odp_owner_space: space, people: [{ tags: ["chess"] }] }]);
    expect(result.state.lights.map((l) => l.household_id)).toEqual([member.id]);
    expect(reader).not.toHaveBeenCalled();
    expect(mocks.readOwnerMedia).not.toHaveBeenCalled();
  });

  it("takes only current, scoped intimate tags and preserves ordinary Browse when a check fails", async () => {
    const own = { id: "hh_own", example: false, people: [{ id: "p_own", intimate_tags: ["switch"] }] };
    const peers = Array.from({ length: 13 }, (_, index) => ({
      id: `hh_peer_${index}`, example: false, people: [{ id: `p_peer_${index}`, intimate_tags: ["switch"], tags: ["chess"] }],
    }));
    const sample = { id: "hh_odp_sample_01", example: true, people: [{ id: "p_sample", intimate_tags: ["switch"] }] };
    const hidden = { id: "hh_hidden", example: false, people: [{ id: "p_hidden", intimate_tags: ["switch"] }] };
    const records = [own, ...peers, sample, hidden];
    mocks.call.mockResolvedValue({
      state: {
        version: 2, households: records,
        lights: records.map((h) => ({ id: h.id, household_id: h.id, status: "on", when: { kind: "open" } })),
        knocks: [], mandates: [], activity: [], script: {},
      },
      me: { person_id: "p_own", household_id: own.id },
      odp_sample_ids: [sample.id],
      odp_links: peers.map((h) => ({ household_id: h.id, did: `did:example:${h.id}`, space_uri: `space:${h.id}` })),
    });
    mocks.restoreSpace.mockResolvedValue(null);
    mocks.invoke.mockImplementation(async (_name, { body }) => {
      if (body.operation === "intimate-settings") return { data: { ok: true, apps: [{ id: "cherishly", name: "Cherishly" }],
        settings: { tags: ["dominant"], show: true, visibility: "matches", appIds: ["cherishly"] } }, error: null };
      if (body.personIds.includes("p_peer_12")) throw new Error("View check unavailable");
      return { data: { ok: true, tagsByPerson: {
        p_peer_1: ["submissive", "submissive", "chess", 17, "not-a-tag"],
        p_peer_12: ["switch"], p_sample: ["switch"], p_hidden: ["switch"],
      } }, error: null };
    });

    const onEarly = vi.fn();
    const result = await loadStreet(onEarly);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const [state] of onEarly.mock.calls) {
      expect(state.households.flatMap((h: { people: unknown[] }) => h.people)).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ intimate_tags: expect.any(Array) }),
      ]));
    }
    const requests = mocks.invoke.mock.calls.map(([, options]) => options.body).filter((body) => body.operation === "intimate-view");
    expect(requests.map(({ personIds }) => personIds.length)).toEqual([12, 1]);
    expect(requests.flatMap(({ personIds }) => personIds)).not.toContain("p_hidden");
    expect(result.state.households.flatMap((h) => h.people).filter((p) => p.intimate_tags)).toMatchObject([
      { id: "p_own", intimate_tags: ["dominant"] }, { id: "p_peer_1", intimate_tags: ["submissive"] },
    ]);
    expect(result.state.households.find((h) => h.id === "hh_peer_12")?.people[0]?.tags).toEqual(["chess"]);
  });
});

describe("the sign-up metadata", () => {
  const form = { email: "A@b.co", password: "password123", name: "Ada", age: 30, adult: true, consent: true };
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
      age: 30,
      adult: true,
      consent: true,
      email: "a@b.c",
      password: "pw",
    } as Parameters<typeof signUp>[0]);
    expect(mocks.authSignUp.mock.calls[0]?.[0].options.data.terms).toBe(TERMS_VERSION);
    expect(TERMS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("signing in with a code", () => {
  it("asks for a code, creating the account for a new address", async () => {
    mocks.signInWithOtp.mockResolvedValue({ error: null });
    await requestSignInCode(" Pat@Example.com ", "tok");
    expect(mocks.signInWithOtp).toHaveBeenCalledWith({
      email: "pat@example.com",
      options: { shouldCreateUser: true, captchaToken: "tok" },
    });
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

  it("finishes sign-up with the terms version and the adult tick implied", async () => {
    mocks.call.mockResolvedValue({ ok: true });
    expect(await finishSignUp({ name: " Pat ", age: 30, consent: true })).toEqual({ ok: true });
    expect(mocks.call).toHaveBeenCalledWith(expect.anything(), "finish_sign_up", {
      p_name: "Pat",
      p_age: 30,
      p_adult: true,
      p_consent: true,
      p_terms: TERMS_VERSION,
    });
  });
});

describe("the kept demo adopts a projected profile at sign-in", () => {
  it("asks the server to adopt once, then reads the street again so the member lands on the profile", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "u_adopt" } } });
    mocks.invoke.mockResolvedValue({ data: { ok: true }, error: null });
    const hh = { id: "hh_a", example: false, people: [{ id: "p_a" }] };
    const street = { state: { version: 2, households: [hh], lights: [], knocks: [] }, me: { person_id: "p_a", household_id: "hh_a" } };
    mocks.call.mockResolvedValue(street);
    mocks.restoreSpace.mockResolvedValue(null);
    await loadStreet();
    const adopts = () => mocks.invoke.mock.calls.filter(([name, o]) => name === "odp-managed" && o?.body?.operation === "adopt-projected-profile");
    expect(adopts()).toHaveLength(1);
    const streets = mocks.call.mock.calls.filter(([, name]) => name === "street_view").length;
    expect(streets).toBe(2);
    await loadStreet();
    expect(adopts()).toHaveLength(1);
  });
});
