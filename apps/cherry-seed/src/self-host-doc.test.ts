import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// docs/self-host.md names the settings each edge function reads. Whoever follows that table must end up
// with an app that works, so the table is compared here with what the function code really reads. The
// same test runs on the exported copy, where it reads that copy's own file.

const FUNCTIONS = "supabase/functions";
const DOC = "docs/self-host.md";
/** In Cherishly's checkout the exported copy has its own version of the file, kept beside the export's tools. */
const STAND_IN = "open-source/stand-ins/docs/self-host.md";
/** The export's list of what stays closed. It is not part of the copy, and there no function is closed. */
const MANIFEST = "open-source/manifest.json";
/** Functions of Cherishly alone (the closed half): the table does not name them, and the copy has no such folder. */
const NOT_IN_THE_TABLE: string[] = existsSync(MANIFEST)
  ? (JSON.parse(readFileSync(MANIFEST, "utf8")).rules as { class: string; pattern: string }[])
      .filter((rule) => rule.class === "closed")
      .map((rule) => /^supabase\/functions\/([a-z-]+)\/\*\*$/.exec(rule.pattern)?.[1])
      .filter((name) => name !== undefined)
  : [];
/** What `_shared/settings.ts` reads for each helper a function calls. */
const HELPERS: Record<string, string> = {
  appJwkSecret: "ODP_APP_JWK",
  feedToken: "ODP_FEED_TOKEN",
  webhookToken: "ODP_WEBHOOK_TOKEN",
  profileHomesSecret: "ODP_PROFILE_HOMES",
  appId: "ODP_APP_ID",
  appName: "ODP_APP_NAME",
};

const isCode = (file: string) => file.endsWith(".ts") && !/\.test\.ts$/.test(file);

/** The files a function is made of: its folder, and every `_shared` file those import, again and again. */
function filesOf(fn: string): string[] {
  const seen = new Set<string>();
  const queue = readdirSync(path.join(FUNCTIONS, fn))
    .filter(isCode)
    .map((f) => path.join(FUNCTIONS, fn, f));
  while (queue.length) {
    const file = queue.pop() as string;
    if (seen.has(file) || path.basename(file) === "settings.ts") continue;
    seen.add(file);
    for (const [, from] of readFileSync(file, "utf8").matchAll(/from\s+"(\.[^"]+\.ts)"/g)) {
      const next = path.normalize(path.join(path.dirname(file), from as string));
      if (isCode(next) && existsSync(next)) queue.push(next);
    }
  }
  return [...seen];
}

/** The names of the settings the code reads (the old `ODP_CHERISHLY_*` names are honoured beside the new ones). */
function readBy(fn: string): string[] {
  const names = new Set<string>();
  for (const file of filesOf(fn)) {
    const code = readFileSync(file, "utf8");
    for (const m of code.matchAll(
      /(?:Deno\.env\.get|\bsetting|\bsettingOrBrand)\(\s*"([A-Z][A-Z0-9_]+)"/g,
    ))
      names.add(m[1] as string);
    for (const [helper, name] of Object.entries(HELPERS)) {
      // a function may import the helper under another name (`feedToken as feedTokenSecret`)
      const called = [
        helper,
        ...[...code.matchAll(new RegExp(`\\b${helper}\\s+as\\s+(\\w+)`, "g"))].map((m) => m[1]),
      ];
      if (
        called.some((n) =>
          new RegExp(`(?<![\\w.])${n}\\(`).test(code.replace(/export (?:const|function) \w+/g, "")),
        )
      )
        names.add(name);
    }
  }
  return [...names].sort();
}

/** What the table says each function reads. */
function tableOf(doc: string): Record<string, string[]> {
  const rows: Record<string, string[]> = {};
  for (const line of doc.split("\n")) {
    const row = /^\|\s*`([a-z-]+)`\s*\|(.*)\|\s*$/.exec(line);
    if (row)
      rows[row[1] as string] = [...(row[2] as string).matchAll(/`([A-Z][A-Z0-9_]+)`/g)]
        .map((m) => m[1] as string)
        .sort();
  }
  return rows;
}

const FILES = [DOC, STAND_IN].filter((file) => existsSync(file));
const present = readdirSync(FUNCTIONS, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== "_shared")
  .map((d) => d.name);

describe.each(FILES)("the settings table in %s", (file) => {
  const doc = readFileSync(file, "utf8");
  const table = tableOf(doc);

  it("has a row for every function of the app that reads a setting", () => {
    const missing = present.filter(
      (fn) => !NOT_IN_THE_TABLE.includes(fn) && !(fn in table) && readBy(fn).length > 0,
    );
    expect(missing).toEqual([]);
  });

  it("names only functions that are there, or that belong to Cherishly alone", () => {
    expect(
      Object.keys(table).filter((fn) => !present.includes(fn) && !NOT_IN_THE_TABLE.includes(fn)),
    ).toEqual([]);
  });

  it.each(["odp-bind", "odp-managed"])("lists exactly the settings %s reads", (fn) => {
    expect(table[fn]).toBeDefined();
    expect(table[fn]).toEqual(readBy(fn));
  });

  it("names none of the older ODP_CHERISHLY_ settings in the table", () => {
    expect(
      Object.values(table)
        .flat()
        .filter((name) => name.startsWith("ODP_CHERISHLY_")),
    ).toEqual([]);
  });
});

describe("the title of the exported copy's file", () => {
  it("does not name Cherishly: that copy is another app", () => {
    // the file at docs/self-host.md is the stand-in there; here the stand-in is beside the export's tools
    const exported = existsSync(STAND_IN) ? STAND_IN : DOC;
    const title = readFileSync(exported, "utf8").split("\n", 1)[0];
    const isCopy = exported === STAND_IN || !existsSync(MANIFEST);
    if (isCopy) expect(title).not.toMatch(/Cherishly/i);
  });
});
