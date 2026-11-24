import { describe, expect, it } from "vitest";
import { actionToRpc, protocolErrorOf } from "./rpc";

describe("app actions reach the database functions", () => {
  it("maps each action to its function and named arguments, leaving out what was not given", () => {
    expect(actionToRpc({ type: "sendKnock", light_id: "li_1", reason: "r" })).toEqual({
      fn: "send_knock",
      args: { p_light_id: "li_1", p_reason: "r" },
    });
    expect(
      actionToRpc({ type: "sendKnock", light_id: "li_1", reason: "r", kind: "friends" }),
    ).toEqual({
      fn: "send_knock",
      args: { p_light_id: "li_1", p_reason: "r", p_kind: "friends" },
    });
    expect(actionToRpc({ type: "answerKnock", knock_id: "kn_1", answer: "no" })).toEqual({
      fn: "answer_knock",
      args: { p_knock_id: "kn_1", p_answer: "no" },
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
        type: "editLight",
        light_id: "li_1",
        light: { meet: ["men"], open_to: ["dating"], where: ["vrchat"], headline: "Hi there" },
      }),
    ).toEqual({
      fn: "edit_light",
      args: {
        p_light_id: "li_1",
        p_light: { meet: ["men"], open_to: ["dating"], where: ["vrchat"], headline: "Hi there" },
      },
    });
    for (const [type, fn] of [
      ["turnOffLight", "turn_off_light"],
      ["turnBackOn", "turn_back_on"],
    ] as const)
      expect(actionToRpc({ type, light_id: "li_1" })).toEqual({ fn, args: { p_light_id: "li_1" } });
    expect(actionToRpc({ type: "withdrawKnock", knock_id: "kn_1" }).fn).toBe("withdraw_knock");
    expect(actionToRpc({ type: "verifyPerson" }).fn).toBe("verify_person");
  });

  it("reads a refusal's code from the hint, and a missing grant as signed out", () => {
    const e = protocolErrorOf({ message: "One knock per light.", hint: "already_knocked" });
    expect(e.code).toBe("already_knocked");
    expect(e.message).toBe("One knock per light.");
    expect(
      protocolErrorOf({ message: "permission denied for function x", code: "42501" }).code,
    ).toBe("not_signed_in");
  });
});
