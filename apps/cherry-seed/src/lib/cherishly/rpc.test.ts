import { describe, expect, it } from "vitest";
import { actionToRpc, protocolErrorOf } from "./rpc";

describe("app actions reach the database functions", () => {
  it("maps each action to its function and named arguments, leaving out what was not given", () => {
    expect(actionToRpc({ type: "sendLike", listing_id: "li_1", reason: "r" })).toEqual({
      fn: "send_like",
      args: { p_listing_id: "li_1", p_reason: "r" },
    });
    expect(
      actionToRpc({ type: "sendLike", listing_id: "li_1", reason: "r", kind: "friends" }),
    ).toEqual({
      fn: "send_like",
      args: { p_listing_id: "li_1", p_reason: "r", p_kind: "friends" },
    });
    expect(actionToRpc({ type: "answerLike", like_id: "kn_1", answer: "no" })).toEqual({
      fn: "answer_like",
      args: { p_like_id: "kn_1", p_answer: "no" },
    });
    expect(actionToRpc({ type: "setMandate", may: { browse: true } })).toEqual({
      fn: "set_mandate",
      args: { p_may: { browse: true } },
    });
    expect(actionToRpc({ type: "updateProfile", about: "We like VR." })).toEqual({
      fn: "update_profile",
      args: { p_about: "We like VR." },
    });
    expect(actionToRpc({ type: "updatePartner", person_id: "p_bea", age: 33 })).toEqual({
      fn: "update_partner",
      args: { p_person_id: "p_bea", p_age: 33 },
    });
    expect(
      actionToRpc({
        type: "editListing",
        listing_id: "li_1",
        listing: { meet: ["men"], open_to: ["dating"], where: ["vrchat"], headline: "Hi there" },
      }),
    ).toEqual({
      fn: "edit_listing",
      args: {
        p_listing_id: "li_1",
        p_listing: { meet: ["men"], open_to: ["dating"], where: ["vrchat"], headline: "Hi there" },
      },
    });
    for (const [type, fn] of [
      ["removeListing", "remove_listing"],
      ["turnBackOn", "turn_back_on"],
    ] as const)
      expect(actionToRpc({ type, listing_id: "li_1" })).toEqual({ fn, args: { p_listing_id: "li_1" } });
    expect(actionToRpc({ type: "withdrawLike", like_id: "kn_1" }).fn).toBe("withdraw_like");
    expect(actionToRpc({ type: "verifyPerson" }).fn).toBe("verify_person");
  });

  it("reads a refusal's code from the hint, and a missing grant as signed out", () => {
    const e = protocolErrorOf({ message: "One like per listing.", hint: "already_liked" });
    expect(e.code).toBe("already_liked");
    expect(e.message).toBe("One like per listing.");
    expect(
      protocolErrorOf({ message: "permission denied for function x", code: "42501" }).code,
    ).toBe("not_signed_in");
  });
});
