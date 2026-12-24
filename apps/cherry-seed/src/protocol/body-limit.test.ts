import { describe, expect, it } from "vitest";
import { MAX_BODY_BYTES, readCappedText } from "./body-limit";

const post = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Request("https://example.test/mcp", { method: "POST", body, headers });

describe("readCappedText", () => {
  it("reads a body under the limit", async () => {
    expect(await readCappedText(post('{"a":"é"}'), MAX_BODY_BYTES)).toBe('{"a":"é"}');
  });

  it("reads an empty body as an empty string", async () => {
    expect(await readCappedText(post(null), MAX_BODY_BYTES)).toBe("");
  });

  it("refuses a body whose content-length is over the limit, without reading it", async () => {
    const r = post("x", { "content-length": String(MAX_BODY_BYTES + 1) });
    expect(await readCappedText(r, MAX_BODY_BYTES)).toBeNull();
  });

  it("refuses a body over the limit even when no content-length says so", async () => {
    const r = post("x".repeat(MAX_BODY_BYTES + 1));
    r.headers.delete("content-length");
    expect(await readCappedText(r, MAX_BODY_BYTES)).toBeNull();
  });

  it("refuses a body that is larger than its content-length claims", async () => {
    const r = post("x".repeat(2000), { "content-length": "10" });
    expect(await readCappedText(r, 1000)).toBeNull();
  });

  it("takes a body of exactly the limit", async () => {
    expect((await readCappedText(post("x".repeat(1000)), 1000))?.length).toBe(1000);
  });

  it("takes a 1 MB picture sent inline as a data address, and refuses a body over the cap", async () => {
    const bytes = Buffer.alloc(1_000_000, 7).toString("base64");
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "add_profile_picture",
        arguments: { source: `data:image/jpeg;base64,${bytes}` },
      },
    });
    expect(body.length).toBeGreaterThan(1_300_000);
    expect(await readCappedText(post(body), MAX_BODY_BYTES)).toBe(body);
    expect(await readCappedText(post("x".repeat(MAX_BODY_BYTES + 1)), MAX_BODY_BYTES)).toBeNull();
  });
});
