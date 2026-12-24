import { describe, expect, it } from "vitest";
import { actionToRpc } from "./rpc";
import { queuesCheck } from "./check-queue";

describe("the functions that queue the automatic check", () => {
  it("lists the four profile saves and the report, for the app and the door alike", () => {
    for (const fn of ["create_listing", "edit_listing", "update_profile", "update_partner"])
      expect(queuesCheck(fn)).toBe(true);
    expect(queuesCheck("report_household")).toBe(true);
    expect(queuesCheck("send_like")).toBe(false);
  });

  it("covers every app action that saves a profile text", () => {
    const fns = [
      actionToRpc({ type: "createListing", listing: {} } as never).fn,
      actionToRpc({ type: "editListing", listing_id: "l", listing: {} } as never).fn,
    ];
    for (const fn of fns) expect(queuesCheck(fn)).toBe(true);
  });
});
