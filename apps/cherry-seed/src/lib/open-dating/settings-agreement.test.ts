import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APP_ID } from "./server-settings";

const read = (path: string) => readFileSync(path, "utf8");
const value = (source: string, key: string) => new RegExp(`\\b${key}:\\s*"([^"]+)"`).exec(source)?.[1];

describe("browser and server settings agree", () => {
  it("apply the same app id rule", () => {
    const server = /export const APP_ID = \/(.+)\/;/.exec(read("supabase/functions/_shared/settings.ts"))?.[1];
    expect(server).toBe(APP_ID.source);
  });

  it("name the same public home id", () => {
    const server = /const PUBLIC_HOME_ID = "([^"]+)";/.exec(read("supabase/functions/_shared/homes.ts"))?.[1];
    const browser = /const PUBLIC_HOME_ID = "([^"]+)";/.exec(read("src/lib/open-dating/server-settings.ts"))?.[1];
    expect(server).toBeDefined();
    expect(browser).toBe(server);
  });

  it("have the same brand values", () => {
    const browser = read("src/lib/brand-defaults.ts");
    const server = read("supabase/functions/_shared/brand-defaults.ts");
    for (const key of ["appId", "appName", "pdsUrl"]) expect(value(browser, key), key).toBe(value(server, key));
    expect(value(browser, "spaceUri")).toBe(value(server, "sharedSpace"));
  });
});
