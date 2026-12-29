import { beforeEach, expect, it, vi } from "vitest";
import { readProfileSharing, saveProfileSharing } from "./profile-sharing";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/cherishly/client", () => ({ db: () => ({ functions: { invoke } }) }));

beforeEach(() => invoke.mockReset());

it.each(["own_account", "own_password"])(
  "treats a 409 %s as a sharing limitation",
  async (code) => {
    const refusal = () => ({ error: { context: Response.json({ code }, { status: 409 }) } });
    invoke.mockResolvedValueOnce(refusal()).mockResolvedValueOnce(refusal());

    await expect(readProfileSharing()).resolves.toEqual({ ok: false, ownAccount: true });
    await expect(saveProfileSharing({ mode: "cherishly-only", appIds: [] })).resolves.toEqual({
      ok: false,
      ownAccount: true,
    });
  },
);

it("keeps a temporary sharing conflict retryable", async () => {
  const error = "Your profile sharing is updating. Try again in a moment.";
  invoke.mockResolvedValue({ error: { context: Response.json({ error }, { status: 409 }) } });

  await expect(readProfileSharing()).resolves.toEqual({ ok: false, error });
});
