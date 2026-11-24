import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { missingSettingsResponse } from "./missing";

const KEYS = ["APP_PRESET", "APP_SUPABASE_URL", "APP_SUPABASE_PUBLISHABLE_KEY"];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const page = (path: string, accept = "text/html") =>
  new Request(`https://x.example${path}`, { headers: { accept } });

describe("missingSettingsResponse", () => {
  beforeEach(() => {
    process.env["APP_PRESET"] = "meadow";
    delete process.env["APP_SUPABASE_URL"];
    delete process.env["APP_SUPABASE_PUBLISHABLE_KEY"];
  });

  it("answers a page request with a 503 page naming the missing setting", async () => {
    const res = missingSettingsResponse(page("/"));
    expect(res?.status).toBe(503);
    expect(await res?.text()).toContain("APP_SUPABASE_URL");
  });

  it("answers /mcp with a 503 JSON-RPC error", async () => {
    const res = missingSettingsResponse(page("/mcp", "application/json"));
    expect(res?.status).toBe(503);
    const body = await res?.json();
    expect(body.error.message).toContain("APP_SUPABASE_URL");
  });

  it("leaves a request that does not ask for a page alone", () => {
    expect(missingSettingsResponse(page("/assets/a.js", "*/*"))).toBeNull();
  });

  it("is null once the backend is set", () => {
    process.env["APP_SUPABASE_URL"] = "https://b.example";
    process.env["APP_SUPABASE_PUBLISHABLE_KEY"] = "k";
    expect(missingSettingsResponse(page("/"))).toBeNull();
    expect(missingSettingsResponse(page("/mcp"))).toBeNull();
  });
});
