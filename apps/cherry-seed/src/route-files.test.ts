import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ROUTE_FILE_IGNORE_PATTERN } from "./route-files";

// Every file and folder name under src/routes, the way TanStack's route scanner meets them.
function names(dir: string): { name: string; folder: boolean }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => [
    { name: d.name, folder: d.isDirectory() },
    ...(d.isDirectory() ? names(path.join(dir, d.name)) : []),
  ]);
}
// as the scanner applies it (getRouteNodes in @tanstack/router-generator)
const ignored = (name: string) => Boolean(name.match(new RegExp(ROUTE_FILE_IGNORE_PATTERN, "g")));

describe("route discovery and the tests beside the pages (old bug lists #130)", () => {
  const all = names("src/routes");

  it("leaves out every test file in src/routes", () => {
    const tests = all.filter((n) => /\.(test|spec)\.tsx?$/.test(n.name));
    // only a guard that the scan found tests at all: Cherry Seed keeps fewer of them than Cherishly
    expect(tests.length).toBeGreaterThan(5);
    for (const t of tests) expect(ignored(t.name), t.name).toBe(true);
  });

  it("keeps every page and every folder", () => {
    const pages = all.filter((n) => n.folder || !/\.(test|spec)\.tsx?$/.test(n.name));
    expect(pages.some((p) => p.name === "account.tsx")).toBe(true);
    for (const p of pages) expect(ignored(p.name), p.name).toBe(false);
  });

  it("is the pattern the app's build gives the route scanner", () => {
    const config = readFileSync("vite.config.ts", "utf8");
    expect(config).toMatch(/import \{ ROUTE_FILE_IGNORE_PATTERN \} from "\.\/src\/route-files";/);
    expect(config).toMatch(
      /tanstackStart:\s*\{[\s\S]*router:\s*\{\s*routeFileIgnorePattern:\s*ROUTE_FILE_IGNORE_PATTERN\s*\}/,
    );
  });
});
