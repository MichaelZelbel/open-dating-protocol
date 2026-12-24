import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CONSENT_KEY, GATE_SCRIPT, STAT_ROUTES, saveConsent } from "./consent";

// The gate patches this window's fetch, XMLHttpRequest, sendBeacon, document.cookie and script
// src once, as it does in <head> on every page. The originals are spies, so the tests see exactly
// what would have reached the network. Vitest gives every test file its own window.

const fetchSpy = vi.fn(async (..._args: unknown[]) => new Response(null, { status: 202 }));
const beaconSpy = vi.fn((..._args: unknown[]) => true);
let xhrSend: ReturnType<typeof vi.fn>;

type ConsentWindow = Window & { dataLayer?: unknown[] };

beforeAll(() => {
  localStorage.clear();
  window.fetch = fetchSpy as unknown as typeof fetch;
  Object.defineProperty(navigator, "sendBeacon", {
    value: beaconSpy,
    configurable: true,
    writable: true,
  });
  xhrSend = vi.fn();
  XMLHttpRequest.prototype.send = xhrSend as unknown as XMLHttpRequest["send"];
  new Function(GATE_SCRIPT)();
});

beforeEach(() => {
  localStorage.clear();
  fetchSpy.mockClear();
  beaconSpy.mockClear();
  xhrSend.mockClear();
});

afterEach(() => {
  document.head.querySelectorAll("script[data-test]").forEach((s) => s.remove());
});

const TRACK = "/__l5e/trackevents";
const TRACK_ABS = `${location.origin}/__l5e/trackevents`;
const REPLAY = "/__l5e/replay";
const RRWEB = "/__l5e/rrweb-record.js";

async function viaFetch(url: string | Request) {
  fetchSpy.mockClear();
  const res = await window.fetch(url, { method: "POST", body: "{}" });
  return { sent: fetchSpy.mock.calls.length === 1, status: res?.status };
}

function viaBeacon(url: string) {
  beaconSpy.mockClear();
  const queued = navigator.sendBeacon(url, "{}");
  return { sent: beaconSpy.mock.calls.length === 1, queued };
}

function viaXhr(url: string) {
  xhrSend.mockClear();
  const x = new XMLHttpRequest();
  x.open("POST", url);
  x.send("{}");
  return xhrSend.mock.calls.length === 1;
}

function scriptSrc(url: string, how: "property" | "attribute") {
  const s = document.createElement("script");
  if (how === "property") s.src = url;
  else s.setAttribute("src", url);
  return s.getAttribute("src");
}

describe("consent gate: no choice made yet", () => {
  it("holds the host's statistics back, by fetch, sendBeacon and XHR", async () => {
    expect((await viaFetch(TRACK)).sent).toBe(false);
    expect((await viaFetch(TRACK_ABS)).sent).toBe(false);
    expect((await viaFetch(new Request(TRACK_ABS, { method: "POST" }))).sent).toBe(false);
    expect((await viaFetch("/some/base/__l5e/trackevents")).sent).toBe(false);
    expect(viaBeacon(TRACK)).toEqual({ sent: false, queued: true });
    expect(viaBeacon(TRACK_ABS).sent).toBe(false);
    expect(viaXhr(TRACK)).toBe(false);
    expect(viaXhr(TRACK_ABS)).toBe(false);
  });

  it("answers a held report as if it went through, so the script does not retry", async () => {
    expect((await viaFetch(TRACK)).status).toBe(204);
  });

  it("holds the old /~api/analytics reports back too", async () => {
    expect((await viaFetch("/~api/analytics")).sent).toBe(false);
    expect(viaBeacon("/~api/analytics").sent).toBe(false);
    expect(viaXhr("/~api/analytics")).toBe(false);
  });

  it("blocks session replay", async () => {
    expect((await viaFetch(REPLAY)).sent).toBe(false);
    expect(viaBeacon(REPLAY).sent).toBe(false);
    expect(viaXhr(REPLAY)).toBe(false);
  });

  it("lets every other request through", async () => {
    expect((await viaFetch("https://db.example.co/rest/v1/profiles")).sent).toBe(true);
    expect((await viaFetch("/api/health")).sent).toBe(true);
    expect(viaBeacon("/api/health").sent).toBe(true);
    expect(viaXhr("/api/health")).toBe(true);
  });

  it("matches the path only, never a query that happens to mention it", async () => {
    expect((await viaFetch("/search?q=/__l5e/trackevents")).sent).toBe(true);
  });

  it("does not let the old statistics write their session-id cookie", () => {
    document.cookie = "session-id=abc; path=/";
    expect(document.cookie).not.toContain("session-id=abc");
  });
});

describe("consent gate: Just the essentials", () => {
  beforeEach(() => saveConsent("essential"));

  it("holds the statistics back", async () => {
    expect((await viaFetch(TRACK)).sent).toBe(false);
    expect(viaBeacon(TRACK).sent).toBe(false);
    expect(viaXhr(TRACK)).toBe(false);
  });

  it("blocks session replay", async () => {
    expect((await viaFetch(REPLAY)).sent).toBe(false);
  });
});

describe("consent gate: Accept all", () => {
  beforeEach(() => saveConsent("all"));

  it("lets the statistics through, by fetch, sendBeacon and XHR", async () => {
    expect((await viaFetch(TRACK)).sent).toBe(true);
    expect((await viaFetch(TRACK_ABS)).sent).toBe(true);
    expect(viaBeacon(TRACK).sent).toBe(true);
    expect(viaXhr(TRACK)).toBe(true);
  });

  it("still never sends a session replay", async () => {
    const r = await viaFetch(REPLAY);
    expect(r.sent).toBe(false);
    // refused, so the recorder stops instead of recording into nowhere
    expect(r.status).toBe(403);
    expect((await viaFetch(`${location.origin}${REPLAY}`)).sent).toBe(false);
    expect(viaBeacon(REPLAY).sent).toBe(false);
    expect(viaXhr(REPLAY)).toBe(false);
  });

  it("lets the old statistics set their cookie", () => {
    document.cookie = "session-id=accepted; path=/";
    expect(document.cookie).toContain("session-id=accepted");
    saveConsent("essential");
    expect(document.cookie).not.toContain("session-id=accepted");
  });
});

describe("consent gate: changing the choice counts at once, without a reload", () => {
  it("stops the statistics the moment consent is withdrawn", async () => {
    saveConsent("all");
    expect((await viaFetch(TRACK)).sent).toBe(true);
    expect(viaBeacon(TRACK).sent).toBe(true);
    saveConsent("essential");
    expect((await viaFetch(TRACK)).sent).toBe(false);
    expect(viaBeacon(TRACK).sent).toBe(false);
    expect(viaXhr(TRACK)).toBe(false);
  });

  it("starts them the moment Accept all is chosen", async () => {
    expect((await viaFetch(TRACK)).sent).toBe(false);
    saveConsent("all");
    expect((await viaFetch(TRACK)).sent).toBe(true);
  });
});

describe("consent gate: the screen recorder script", () => {
  it.each(["property", "attribute"] as const)(
    "is never given its address (set by %s), whatever the choice",
    (how) => {
      expect(scriptSrc(RRWEB, how)).toBeNull();
      expect(scriptSrc(`${location.origin}${RRWEB}`, how)).toBeNull();
      saveConsent("all");
      expect(scriptSrc(RRWEB, how)).toBeNull();
    },
  );

  it("leaves every other script alone, the host's statistics script included", () => {
    expect(scriptSrc("/__l5e/events.00d4a6f074300b8e.js", "property")).toBe(
      "/__l5e/events.00d4a6f074300b8e.js",
    );
    expect(scriptSrc("/assets/index.js", "property")).toBe("/assets/index.js");
    expect(scriptSrc("/assets/other.js", "attribute")).toBe("/assets/other.js");
  });
});

describe("consent gate: addresses moved by the host's script tag", () => {
  beforeEach(() => {
    const tag = document.createElement("script");
    tag.setAttribute("data-test", "");
    tag.setAttribute("data-track-url", "https://collect.example/t");
    tag.setAttribute("data-replay-url", "https://collect.example/r");
    tag.setAttribute("data-replay-script-url", "https://collect.example/rec.js");
    document.head.appendChild(tag);
  });

  it("holds a moved statistics address back until Accept all", async () => {
    expect((await viaFetch("https://collect.example/t")).sent).toBe(false);
    expect(viaBeacon("https://collect.example/t").sent).toBe(false);
    saveConsent("all");
    expect((await viaFetch("https://collect.example/t")).sent).toBe(true);
  });

  it("never sends to a moved replay address or loads a moved recorder", async () => {
    saveConsent("all");
    expect((await viaFetch("https://collect.example/r")).sent).toBe(false);
    expect(viaXhr("https://collect.example/r")).toBe(false);
    expect(scriptSrc("https://collect.example/rec.js", "property")).toBeNull();
  });
});

describe("consent gate: Google Consent Mode", () => {
  const consentEntries = () =>
    ((window as ConsentWindow).dataLayer ?? []).filter(
      (e): e is [string, string, Record<string, string>] => Array.isArray(e) && e[0] === "consent",
    );

  it("starts with statistics denied", () => {
    expect(consentEntries()[0]).toEqual([
      "consent",
      "default",
      expect.objectContaining({ analytics_storage: "denied" }),
    ]);
  });

  it("grants statistics on Accept all and denies them again on Just the essentials", () => {
    saveConsent("all");
    expect(consentEntries().at(-1)).toEqual([
      "consent",
      "update",
      { analytics_storage: "granted" },
    ]);
    saveConsent("essential");
    expect(consentEntries().at(-1)).toEqual(["consent", "update", { analytics_storage: "denied" }]);
  });

  it("denies statistics again when another tab clears this site's storage", () => {
    saveConsent("all");
    localStorage.clear();
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    expect(consentEntries().at(-1)).toEqual(["consent", "update", { analytics_storage: "denied" }]);
  });

  it("follows a choice made in another tab", () => {
    localStorage.setItem(CONSENT_KEY, "all");
    window.dispatchEvent(new StorageEvent("storage", { key: CONSENT_KEY, newValue: "all" }));
    expect(consentEntries().at(-1)).toEqual([
      "consent",
      "update",
      { analytics_storage: "granted" },
    ]);
  });
});

// ---- Nothing personal leaves in a statistics report ----

type Report = { events: Array<{ event_name: string; properties: Record<string, unknown> }> };

function report(...props: Array<Record<string, unknown>>): string {
  return JSON.stringify({
    envelope_schema_version: 1,
    batch_id: "4b0c2f1e-0000-4000-8000-000000000001",
    sent_at: "2026-12-09T20:00:00.000Z",
    sdk: { name: "lovable-user-app-events", version: "0.3.0" },
    automated: false,
    artifact: {
      kind: "dwl_content_hash",
      id: "f7d5",
      commit_sha: "cdfb746",
      context_token: "v1.eyJ0.c2ln",
    },
    events: props.map((properties, n) => ({
      event_id: `e-${n}`,
      event_name: "lovable.page_viewed",
      event_schema_version: 1,
      event_time: "2026-12-09T20:00:00.000Z",
      session_id: "s-1",
      page_view_id: "p-1",
      trace_id: "t-1",
      span_id: "x-1",
      properties,
    })),
  });
}

/** What the gate lets out for one report body sent by fetch: the parsed body, or null when it was dropped. */
async function sentByFetch(body: unknown): Promise<Report | null> {
  fetchSpy.mockClear();
  await window.fetch(TRACK, { method: "POST", body: body as BodyInit, keepalive: true });
  const call = fetchSpy.mock.calls[0];
  if (!call) return null;
  const init = call[1] as RequestInit;
  expect(init.keepalive).toBe(true);
  return JSON.parse(init.body as string) as Report;
}

const propsOf = (r: Report | null, n = 0) => r?.events[n]?.properties;
const pathOf = async (urlPath: string) =>
  propsOf(await sentByFetch(report({ url_path: urlPath })))?.["url_path"];

describe("statistics reports: every page address becomes its route pattern", () => {
  beforeEach(() => saveConsent("all"));

  it.each(STAT_ROUTES.map((r) => [r] as const))("%s", async (pattern) => {
    const real = pattern.replace(/:(\w+)/g, (_m, name: string) => `SECRET-${name}-9f3K`);
    const sent = await sentByFetch(report({ url_path: real }));
    expect(propsOf(sent)?.["url_path"]).toBe(pattern);
    expect(JSON.stringify(sent)).not.toContain("SECRET");
  });

  it("covers the addresses that carry a result, a token or a name", async () => {
    expect(await pathOf("/together/c/k3Xa9")).toBe("/together/c/:code");
    expect(await pathOf("/together/u/kira")).toBe("/together/u/:name");
    expect(await pathOf("/together/card/k3Xa9.png")).toBe("/together/card/:code");
    expect(await pathOf("/join/tok_8a7b6c")).toBe("/join/:token");
    expect(await pathOf("/invite/FRIENDS-42")).toBe("/invite/:code");
    expect(await pathOf("/waitlist/confirm/w-token-1")).toBe("/waitlist/confirm/:token");
    expect(await pathOf("/waitlist/leave/w-token-2")).toBe("/waitlist/leave/:token");
    expect(await pathOf("/auth/confirm/L3RvZ2V0aGVyL2Mvazs")).toBe("/auth/confirm/:next");
    expect(await pathOf("/browse/7f9c2d1e-0d4b-4c1a-9a55-0e3b2c1d4f5a")).toBe("/browse/:profileId");
    expect(await pathOf("/chats/0e3b2c1d-4f5a-4c1a-9a55-7f9c2d1e0d4b")).toBe(
      "/chats/:conversationId",
    );
  });

  it("keeps fixed pages and build files as they are", async () => {
    expect(await pathOf("/")).toBe("/");
    expect(await pathOf("/together/chart")).toBe("/together/chart");
    expect(await pathOf("/Privacy")).toBe("/privacy");
    expect(await pathOf("/assets/index-Bj3X7Zsv.js")).toBe("/assets/index-Bj3X7Zsv.js");
  });

  it("never passes through a path it does not know", async () => {
    expect(await pathOf("/kira")).toBe("/:x");
    expect(await pathOf("/browse/abc/photos")).toBe("/browse/:x");
    expect(await pathOf("/someone-private/abc/def")).toBe("/:x/:x");
    expect(await pathOf("/assets/../join/tok")).toBe("/:x/:x");
    expect(await pathOf("/assets/%2e%2e/join/tok")).toBe("/:x/:x");
    expect(await pathOf("/assets/sub/tok")).toBe("/:x/:x");
  });
});

describe("statistics reports: hash, query and referrer", () => {
  beforeEach(() => saveConsent("all"));

  it("always drops the hash and keeps only utm_* of a query", async () => {
    const sent = await sentByFetch(
      report({
        url_path: "/together/c/k3Xa9#Anna:kind=12,15,9",
        message: `seen ${location.origin}/waitlist?r=RESULTCODE&utm_source=news&utm_medium=mail#Anna`,
        stack: "at /signin?next=%2Ftogether%2Fc%2Fk3Xa9%23Anna",
      }),
    );
    const p = propsOf(sent);
    expect(p?.["url_path"]).toBe("/together/c/:code");
    expect(p?.["message"]).toBe(`seen ${location.origin}/waitlist?utm_source=news&utm_medium=mail`);
    expect(p?.["stack"]).toBe("at /signin");
    const semi = propsOf(
      await sentByFetch(report({ message: "/waitlist?utm_source=x;r=RESULTCODE" })),
    );
    expect(semi?.["message"]).toBe("/waitlist?utm_source=x");
    const all = JSON.stringify(sent);
    for (const secret of ["#", "Anna", "RESULTCODE", "k3Xa9", "next="])
      expect(all).not.toContain(secret);
  });

  it("scrubs a referrer from this site and keeps only the origin of another one", async () => {
    const sent = await sentByFetch(
      report(
        { url_path: "/signin", referrer_host: "cherishly.love", referrer_path: "/join/tok_8a7b6c" },
        { url_path: "/", referrer_host: "news.example", referrer_path: "/story/anna-and-ben" },
        { url_path: "/together/u/kira", referrer_host: "togethertest.org", referrer_path: "/kira" },
        { url_path: "/", referrer_host: "localhost:3000", referrer_path: "/chats/abc-1" },
      ),
    );
    expect(propsOf(sent, 0)).toMatchObject({
      referrer_host: "cherishly.love",
      referrer_path: "/join/:token",
    });
    expect(propsOf(sent, 1)).toMatchObject({ referrer_host: "news.example", referrer_path: "" });
    expect(propsOf(sent, 2)).toMatchObject({
      referrer_host: "togethertest.org",
      referrer_path: "/:name",
    });
    expect(propsOf(sent, 3)).toMatchObject({ referrer_path: "/chats/:conversationId" });
  });

  it("reports the test's short addresses on togethertest.org as the test's routes", async () => {
    const sent = await sentByFetch(
      report(
        { url_path: "/", url_host: "togethertest.org" },
        { url_path: "/ai", url_host: "togethertest.org" },
        { url_path: "/c/k3Xa9#Anna:kind=12", url_host: "togethertest.org" },
        { url_path: "/Science", url_host: "togethertest.org" },
        {
          url_path: "/kira",
          url_host: "togethertest.org",
          referrer_host: "togethertest.org",
          referrer_path: "/chart",
        },
        { url_path: "/r", url_host: "togethertest.org" },
        { url_path: "/a", url_host: "togethertest.org" },
        { url_path: "/c", url_host: "togethertest.org" },
        // cherishly.love has no such short addresses
        { url_path: "/ai", url_host: "cherishly.love" },
      ),
    );
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => propsOf(sent, i)?.["url_path"])).toEqual([
      "/together",
      "/together/ai",
      "/together/c/:code",
      "/together/science",
      "/:name",
      "/together/r",
      "/together/a",
      "/together/c",
      "/:x",
    ]);
    expect(propsOf(sent, 4)?.["referrer_path"]).toBe("/together/chart");
    const p = propsOf(
      await sentByFetch(report({ message: "from https://togethertest.org/c/k3Xa9#Anna" })),
    );
    expect(p?.["message"]).toBe("from https://togethertest.org/together/c/:code");
    expect(JSON.stringify(sent)).not.toContain("k3Xa9");
  });

  it("treats a single unknown word on togethertest.org as a kept result's name", async () => {
    const p = propsOf(
      await sentByFetch(report({ message: "from https://togethertest.org/kira#Anna" })),
    );
    expect(p?.["message"]).toBe("from https://togethertest.org/:name");
  });
});

describe("statistics reports: errors and load failures", () => {
  beforeEach(() => saveConsent("all"));

  it("scrubs addresses inside an error's message, stack, file and context", async () => {
    const p = propsOf(
      await sentByFetch(
        report({
          message: "Response 404 at https://cherishly.love/join/tok_8a7b6c",
          name: "Error",
          stack: `Error: boom\n    at f (${location.origin}/assets/index-B.js:1:20)\n    at g (https://cdn.example/lib/anna.js:2:3)`,
          filename: "/together/u/kira",
          context: {
            source: "react_error_boundary",
            route: "/chats/abc-1",
            nested: { deeper: ["/join/tok_2"] },
          },
        }),
      ),
    );
    expect(p?.["message"]).toBe("Response 404 at https://cherishly.love/join/:token");
    expect(p?.["stack"]).toBe(
      `Error: boom\n    at f (${location.origin}/assets/index-B.js:1:20)\n    at g (https://cdn.example)`,
    );
    expect(p?.["filename"]).toBe("/together/u/:name");
    expect(p?.["context"]).toEqual({
      source: "react_error_boundary",
      route: "/chats/:conversationId",
      nested: { deeper: ["/join/:token"] },
    });
  });

  it("keeps only the host of a file that failed to load from another site", async () => {
    const sent = await sentByFetch(
      report(
        { url_host: "abc.supabase.co", url_path: "/storage/v1/object/sign/photos/u-1/a.jpg" },
        { url_host: "cherishly.love", url_path: "/together/card/k3Xa9.png" },
      ),
    );
    expect(propsOf(sent, 0)).toMatchObject({ url_host: "abc.supabase.co", url_path: null });
    expect(propsOf(sent, 1)).toMatchObject({
      url_host: "cherishly.love",
      url_path: "/together/card/:code",
    });
  });

  it("leaves the report's own fields alone", async () => {
    const sent = await sentByFetch(
      report({ url_path: "/", engagement_time_ms: 1200, campaign_source: "news" }),
    );
    expect(sent).toMatchObject({
      batch_id: "4b0c2f1e-0000-4000-8000-000000000001",
      artifact: { context_token: "v1.eyJ0.c2ln" },
      events: [
        {
          event_id: "e-0",
          properties: { url_path: "/", engagement_time_ms: 1200, campaign_source: "news" },
        },
      ],
    });
  });
});

describe("statistics reports: every way out, and failing closed", () => {
  beforeEach(() => saveConsent("all"));

  it("scrubs every event of a batch", async () => {
    const sent = await sentByFetch(
      report(
        { url_path: "/join/tok_1" },
        { url_path: "/together/c/k3Xa9" },
        { url_path: "/browse/p-77" },
      ),
    );
    expect(sent?.events.map((e) => e.properties["url_path"])).toEqual([
      "/join/:token",
      "/together/c/:code",
      "/browse/:profileId",
    ]);
  });

  it("scrubs a body sent by XHR", () => {
    xhrSend.mockClear();
    const x = new XMLHttpRequest();
    x.open("POST", TRACK);
    x.send(report({ url_path: "/join/tok_1" }));
    const body = JSON.parse(xhrSend.mock.calls[0]?.[0] as string) as Report;
    expect(propsOf(body)?.["url_path"]).toBe("/join/:token");
  });

  it("scrubs a text body sent by sendBeacon", () => {
    beaconSpy.mockClear();
    expect(navigator.sendBeacon(TRACK, report({ url_path: "/join/tok_1" }))).toBe(true);
    const body = JSON.parse(beaconSpy.mock.calls[0]?.[1] as string) as Report;
    expect(propsOf(body)?.["url_path"]).toBe("/join/:token");
  });

  it("refuses a Blob by sendBeacon, so the script falls back to fetch, where it is scrubbed", () => {
    beaconSpy.mockClear();
    const blob = new Blob([report({ url_path: "/join/tok_1" })], { type: "application/json" });
    expect(navigator.sendBeacon(TRACK, blob)).toBe(false);
    expect(beaconSpy).not.toHaveBeenCalled();
  });

  it("scrubs a body that can only be read later", async () => {
    const later = { text: async () => report({ url_path: "/join/tok_1" }) };
    expect(propsOf(await sentByFetch(later))?.["url_path"]).toBe("/join/:token");
  });

  it("drops a report it cannot parse, by every way out", async () => {
    expect(await sentByFetch("not json {")).toBeNull();
    expect(await sentByFetch("42")).toBeNull();
    expect(await sentByFetch(undefined)).toBeNull();
    expect(await sentByFetch(new URLSearchParams("u=/join/tok_1"))).toBeNull();
    beaconSpy.mockClear();
    navigator.sendBeacon(TRACK, "not json {");
    expect(beaconSpy).not.toHaveBeenCalled();
    expect(viaXhr(TRACK)).toBe(true);
    xhrSend.mockClear();
    const x = new XMLHttpRequest();
    x.open("POST", TRACK);
    x.send("not json {");
    expect(xhrSend).not.toHaveBeenCalled();
  });

  it("drops a report sent as a Request object, whose body cannot be read in time", async () => {
    fetchSpy.mockClear();
    await window.fetch(new Request(TRACK_ABS, { method: "POST", body: report({ url_path: "/" }) }));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("leaves every other request's body alone", async () => {
    fetchSpy.mockClear();
    await window.fetch("/api/health", { method: "POST", body: '{"path":"/join/tok_1"}' });
    expect((fetchSpy.mock.calls[0]?.[1] as RequestInit).body).toBe('{"path":"/join/tok_1"}');
  });
});
