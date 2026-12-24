// @vitest-environment node
import { describe, expect, it } from "vitest";
import { clientOf } from "./client-address";

const req = (headers: Record<string, string>) =>
  new Request("https://cherishly.love/mcp", { headers });

describe("the client address used to limit demo sessions", () => {
  it("is the cf-connecting-ip, trimmed", () => {
    expect(clientOf(req({ "cf-connecting-ip": "  203.0.113.7 " }))).toBe("203.0.113.7");
  });

  it("groups IPv6 addresses by their first 64 bits", () => {
    const a = clientOf(req({ "cf-connecting-ip": "2001:db8:1:2:aaaa:bbbb:cccc:dddd" }));
    const b = clientOf(req({ "cf-connecting-ip": "2001:DB8:1:2::1" }));
    const c = clientOf(req({ "cf-connecting-ip": "2001:db8:1:3::1" }));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(clientOf(req({ "cf-connecting-ip": "2001:db8::5" }))).toBe(
      clientOf(req({ "cf-connecting-ip": "2001:db8:0:0:9::1" })),
    );
  });

  it("gives no limit key when the header is missing, and ignores x-real-ip", () => {
    expect(clientOf(req({}))).toBeUndefined();
    expect(clientOf(req({ "x-real-ip": "198.51.100.1" }))).toBeUndefined();
    expect(clientOf(req({ "cf-connecting-ip": "  " }))).toBeUndefined();
  });
});
