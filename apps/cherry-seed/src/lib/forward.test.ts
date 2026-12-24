// @vitest-environment node
import { describe, expect, it } from "vitest";
import { addressAsTyped, namedByProxy, notShared } from "./forward";

const req = (url: string, headers: Record<string, string> = {}, method = "GET") =>
  new Request(url, { method, headers });

describe("the address a visitor typed", () => {
  it("is the request's own when no proxy names another", () => {
    expect(addressAsTyped(req("https://cherishly.love/together"))?.href).toBe(
      "https://cherishly.love/together",
    );
  });

  it("is the one the proxy in front names", () => {
    expect(
      addressAsTyped(
        req("https://cherishly.love/kira?x=1", { "x-original-host": "TogetherTest.org" }),
      )?.href,
    ).toBe("https://togethertest.org/kira?x=1");
  });

  it("ignores a named address that is not a host name", () => {
    for (const bad of ["evil.com/path", "", "a b", "localhost", "x@y.org"])
      expect(
        addressAsTyped(req("https://cherishly.love/", { "x-original-host": bad }))?.hostname,
      ).toBe("cherishly.love");
  });
});

describe("a page of togethertest.org, reached through the proxy", () => {
  const viaProxy = (path: string, method = "GET", host = "togethertest.org") =>
    req(`https://cherishly.love${path}`, { "x-original-host": host, accept: "text/html" }, method);

  it("is never kept by a shared cache, which would show it for cherishly.love's own address", async () => {
    expect(namedByProxy(viaProxy("/"))).toBe(true);
    expect(namedByProxy(req("https://cherishly.love/"))).toBe(false);
    const page = notShared(
      new Response("<html>test</html>", {
        status: 200,
        headers: {
          "content-type": "text/html",
          "cache-control": "public, max-age=3600",
          vary: "Accept-Encoding",
        },
      }),
    );
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("private");
    expect(page.headers.get("vary")).toBe("Accept-Encoding, X-Original-Host");
    expect(page.headers.get("content-type")).toBe("text/html");
    expect(await page.text()).toBe("<html>test</html>");
    // a page that already names the header keeps one mention of it
    const llms = notShared(new Response("x", { headers: { vary: "x-original-host" } }));
    expect(llms.headers.get("vary")).toBe("x-original-host");
    const door = notShared(new Response("{}", { headers: { "cache-control": "no-store" } }));
    expect(door.headers.get("cache-control")).toBe("no-store");
    const moved = notShared(Response.redirect("https://togethertest.org/ai", 307));
    expect(moved.status).toBe(307);
    expect(moved.headers.get("location")).toBe("https://togethertest.org/ai");
    expect(moved.headers.get("cache-control")).toBe("private");
  });
});
