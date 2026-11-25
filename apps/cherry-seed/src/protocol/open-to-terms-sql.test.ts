import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HOUSEHOLD_OPEN_ALL, OPEN_TO_ALL, SINGLE_OPEN_ALL } from "./ops";

const migration = (name: string) =>
  readFileSync(path.resolve(__dirname, "../../db/migrations", name), "utf8");

// The migrations keep their own copies of the open-to vocabulary; this ties them to the TS enums.
const quotedLists = (sql: string) =>
  [...sql.matchAll(/array\[((?:\s*'[a-z_]+',?)+)\s*\]/g)].map((m) =>
    [...m[1]!.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]!),
  );
const sameSet = (a: string[], b: string[]) => expect([...a].sort()).toEqual([...b].sort());

describe("the open-to values the database keeps in its own lists", () => {
  it("agree with the protocol's lists", () => {
    const settings = quotedLists(migration("0046_app_settings.sql"));
    sameSet(settings.find((l) => l.length === OPEN_TO_ALL.length) ?? [], OPEN_TO_ALL);
    const offered = quotedLists(migration("0047_offered_open_to.sql"));
    sameSet(offered.find((l) => l.length === OPEN_TO_ALL.length) ?? [], OPEN_TO_ALL);
    const base = offered.filter((l) => l.length === 8);
    sameSet(base[0] ?? [], SINGLE_OPEN_ALL);
    sameSet(base[1] ?? [], HOUSEHOLD_OPEN_ALL);
  });
});
