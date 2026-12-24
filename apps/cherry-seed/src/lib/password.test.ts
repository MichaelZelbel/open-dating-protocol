import { describe, expect, it, vi } from "vitest";
import { passwordBreached, passwordLengthProblem, passwordLevel, passwordStatus } from "./password";
import { passwordRange } from "./password-range";

// SHA-1 of "password", the classic test vector
const HASH = "5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8";

describe("the password rule", () => {
  it("is at least 12 characters and at most 72 bytes, with no rules about kinds of characters", () => {
    expect(passwordLengthProblem("a".repeat(11))).toBe(
      "The password needs at least 12 characters.",
    );
    expect(passwordLengthProblem("a".repeat(12))).toBeNull();
    expect(passwordLengthProblem("alllowercase")).toBeNull();
    expect(passwordLengthProblem("a".repeat(72))).toBeNull();
    expect(passwordLengthProblem("a".repeat(73))).toBe(
      "Keep the password to at most 72 characters.",
    );
    // the server's hash counts bytes: 30 two-byte letters are 60, 40 are 80
    expect(passwordLengthProblem("ä".repeat(30))).toBeNull();
    expect(passwordLengthProblem("ä".repeat(40))).not.toBeNull();
  });

  it("counts an emoji as one character, as a person does", () => {
    expect(passwordLengthProblem("🙂".repeat(11))).not.toBeNull();
    expect(passwordLengthProblem("🙂".repeat(12))).toBeNull();
  });

  it("has a level for the bar and a short status", () => {
    expect(passwordLevel("")).toBe("empty");
    expect(passwordLevel("short")).toBe("short");
    expect(passwordLevel("long enough now")).toBe("ok");
    expect(passwordLevel("long enough now", true)).toBe("short");
    expect(passwordStatus("")).toBe("");
    expect(passwordStatus("a".repeat(10))).toBe("2 more characters.");
    expect(passwordStatus("a".repeat(11))).toBe("1 more character.");
    expect(passwordStatus("a".repeat(12))).toBe("Good.");
    expect(passwordStatus("a".repeat(12), true)).toBe(
      "Found in a data breach. Choose another one.",
    );
  });
});

describe("the breach check", () => {
  const answer =
    (body: string, status = 200) =>
    async () =>
      new Response(body, { status });

  it("sends only the first five characters of the hash, to Cherishly's own server", async () => {
    const get = vi.fn(answer(""));
    await passwordBreached("password", get);
    expect(get).toHaveBeenCalledWith("/password-check/5BAA6");
  });

  it("finds the rest of the hash in the range, and ignores padding lines", async () => {
    const rest = HASH.slice(5);
    expect(
      await passwordBreached(
        "password",
        answer(`0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n${rest}:9659365\r\n`),
      ),
    ).toBe(true);
    // padding: the same suffix with a count of 0 is not a breach
    expect(await passwordBreached("password", answer(`${rest}:0\r\n`))).toBe(false);
    expect(
      await passwordBreached("password", answer("0018A45C4D1DEF81644B54AB7F969B88D65:1")),
    ).toBe(false);
  });

  it("fails open: an unreachable list lets the password through", async () => {
    expect(await passwordBreached("password", answer("", 503))).toBe(false);
    expect(
      await passwordBreached("password", async () => {
        throw new TypeError("offline");
      }),
    ).toBe(false);
  });
});

describe("the server's range route", () => {
  it("asks Have I Been Pwned with padding and passes the list on", async () => {
    const get = vi.fn(async () => new Response("ABC:1\r\n"));
    const r = await passwordRange("5baa6", get);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("ABC:1\r\n");
    const [url, init] = get.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.pwnedpasswords.com/range/5BAA6");
    expect((init.headers as Record<string, string>)["add-padding"]).toBe("true");
  });

  it("refuses anything but five hexadecimal characters, and asks nobody", async () => {
    const get = vi.fn(async () => new Response(""));
    for (const p of ["5BAA", "5BAA61", "ZZZZZ", "../x"])
      expect((await passwordRange(p, get)).status).toBe(400);
    expect(get).not.toHaveBeenCalled();
  });

  it("answers 503 when the list cannot be reached", async () => {
    expect(
      (await passwordRange("5BAA6", async () => new Response("", { status: 500 }))).status,
    ).toBe(503);
    expect(
      (
        await passwordRange("5BAA6", async () => {
          throw new Error("down");
        })
      ).status,
    ).toBe(503);
  });
});
