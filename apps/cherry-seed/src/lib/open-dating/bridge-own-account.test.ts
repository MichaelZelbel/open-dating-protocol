import { beforeEach, describe, expect, it, vi } from "vitest";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const mocks = vi.hoisted(() => ({
  own: true,
  open: true,
  answer: null as unknown,
  invoke: vi.fn(),
  deleteProfile: vi.fn(),
  removeOurListing: vi.fn(),
}));
vi.mock("./auth", () => ({
  LAB_ENABLED: false,
  requireOwnerSpace: () => {},
  restoreSpace: async () =>
    mocks.open
      ? {
          did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
          ownerSpace: true,
          managed: false,
          own: mocks.own,
          delegationToken: async () => "token for the shared Space",
          space: { deleteProfile: mocks.deleteProfile },
        }
      : null,
}));
vi.mock("./account-space", () => ({ removeOurListing: mocks.removeOurListing }));
vi.mock("@/lib/cherishly/client", () => ({
  db: () => ({
    rpc: async (name: string) => ({
      data:
        name === "my_odp_link"
          ? { household_id: "hh_me", did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" }
          : { me: { person_id: "p_me", household_id: "hh_me" } },
      error: null,
    }),
    functions: { invoke: mocks.invoke },
  }),
}));

import type { Me } from "@/lib/cherishly/api";
import type { State } from "@/protocol/types";
import { bindPortableProfile, syncPortableFromState } from "./bridge";
import { AccountRefused } from "./own-account";

beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(mocks, { own: true, open: true });
  mocks.invoke.mockResolvedValue({ data: { ok: true }, error: null });
});

describe("a profile in the member's own account", () => {
  it("is linked by its owner alone, without asking anything of the old shared Space", async () => {
    await bindPortableProfile("kira");
    expect(mocks.invoke).toHaveBeenCalledWith("odp-bind", {
      body: { operation: "bindOwner", ownerMemberKey: "kira" },
    });
  });

  it("is linked with a proof from the shared Space when it comes from there", async () => {
    mocks.own = false;
    await bindPortableProfile("kira");
    expect(mocks.invoke.mock.calls[0]?.[1].body).toMatchObject({
      delegationToken: "token for the shared Space",
    });
  });

  it("is refused in the server's own words when the account is somebody else's", async () => {
    const refusal = (code: string) => ({
      data: null,
      error: {
        context: Response.json(
          { code, error: "Another person on Cherishly already uses this dating account." },
          { status: 409 },
        ),
      },
    });
    mocks.invoke.mockResolvedValue(refusal("other_person"));
    const refused = await bindPortableProfile("kira").catch((cause: unknown) => cause);
    expect(refused).toBeInstanceOf(AccountRefused);
    expect((refused as Error).message).toBe(
      "Another person on Cherishly already uses this dating account.",
    );
    mocks.invoke.mockResolvedValue(refusal("something else"));
    await expect(bindPortableProfile("kira")).rejects.toThrow("could not finish setting it up");
  });

  it("stays in the account when the member hides it here: only this app's listing goes", async () => {
    const me = { person_id: "p_me", household_id: "hh_me" } as Me;
    const state = {
      households: [{ id: "hh_me", people: [{ id: "p_me" }] }],
      listings: [],
    } as unknown as State;
    await syncPortableFromState(me, state);
    expect(mocks.removeOurListing).toHaveBeenCalledWith(expect.objectContaining({ did: DID }));
    expect(mocks.deleteProfile).not.toHaveBeenCalled();
  });
});
