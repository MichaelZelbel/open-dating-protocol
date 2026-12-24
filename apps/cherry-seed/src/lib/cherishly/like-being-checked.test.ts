import { beforeEach, describe, expect, it, vi } from "vitest";

// A like sent while the member's own profile is being checked (0104_closed_profile_being_checked.sql):
// the database refuses it with being_checked, and the app shows the database's words as they are,
// not the "create a profile" words of a member who has none. Only the database client is a stand-in
// here; the call, the refusal and the plain words are the app's own.
const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("./client", () => ({ db: () => ({ rpc: mocks.rpc }) }));

import { runAction } from "./api";

const like = {
  type: "sendLike",
  listing_id: "li_fred",
  reason: "You sound like a good friend to explore VRChat worlds with.",
} as const;

const refuse = (hint: string, message: string) =>
  mocks.rpc.mockResolvedValue({ data: null, error: { message, hint, code: "P0001" } });

beforeEach(() => mocks.rpc.mockReset());

describe("a like while the member's own profile is being checked", () => {
  it("says the profile is being checked and to try again in a moment", async () => {
    refuse("being_checked", "Your profile is being checked. Try your like again in a moment.");
    expect(await runAction(like)).toEqual({
      ok: false,
      code: "being_checked",
      error: "Your profile is being checked. Try your like again in a moment.",
    });
    expect(mocks.rpc).toHaveBeenCalledWith("send_like", {
      p_listing_id: "li_fred",
      p_reason: like.reason,
    });
  });

  it("says a profile a person looks at cannot like until then, without promising a moment", async () => {
    refuse(
      "being_checked",
      "Your profile is hidden while we look at it, so it cannot send likes until then.",
    );
    expect(await runAction(like)).toEqual({
      ok: false,
      code: "being_checked",
      error: "Your profile is hidden while we look at it, so it cannot send likes until then.",
    });
  });

  it("keeps the words for a member with no profile on", async () => {
    refuse(
      "no_listing",
      "Turn on a listing of your own first: liking shows you to the other side.",
    );
    expect(await runAction(like)).toEqual({
      ok: false,
      code: "no_listing",
      error: "Create a profile of your own first: liking shows you to the other side.",
    });
  });
});
