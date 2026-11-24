import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  checksum,
  isHostedSupabase,
  listMigrations,
  migrate,
  planMigrations,
  refuseHosted,
} from "./migrate-local.mjs";
import { LIVE_REFS } from "./live-refs.mjs";

const fake = vi.hoisted(() => ({ queries: [], applied: [], failOn: null, settings: {} }));
vi.mock("pg", () => ({
  default: {
    Client: class {
      async connect() {}
      async end() {}
      escapeIdentifier(s) {
        return `"${s}"`;
      }
      escapeLiteral(s) {
        return `'${s}'`;
      }
      async query(sql) {
        fake.queries.push(sql);
        if (/^select current_database/.test(sql)) return { rows: [{ db: "postgres" }] };
        const set = /^alter database "postgres" set (\S+) = '(.*)'$/.exec(sql);
        if (set) fake.settings[set[1]] = set[2];
        if (/^show app\.storage_url/.test(sql))
          return { rows: [{ "app.storage_url": fake.settings["app.storage_url"] }] };
        if (/from private\.local_migrations/.test(sql)) return { rows: fake.applied };
        if (fake.failOn && sql.includes(fake.failOn)) throw new Error("boom");
        return { rows: [] };
      }
    },
  },
}));

function migrationsDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mig-"));
  for (const [name, sql] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), sql);
  return dir;
}
const LOCAL = "postgres://u:p@db:5432/postgres";
const ran = () => fake.queries.filter((q) => /^select 'm\d/.test(q));
const ledgerRows = () =>
  fake.queries.filter((q) => q.startsWith("insert into private.local_migrations"));

describe("migrate()", () => {
  beforeEach(() => {
    fake.queries = [];
    fake.applied = [];
    fake.failOn = null;
  });

  it("applies pending files in order, each in its own transaction with its ledger row", async () => {
    const dir = migrationsDir({ "0002.sql": "select 'm2'", "0001.sql": "select 'm1'" });
    expect(await migrate({ connectionString: LOCAL, dir, log() {} })).toEqual([
      "0001.sql",
      "0002.sql",
    ]);
    const steps = fake.queries.filter((q) =>
      /^(begin|commit|rollback|select 'm|insert into private)/.test(q),
    );
    expect(
      steps.map((q) => q.split(" ")[0] + (q.startsWith("select") ? q.slice(7, 11) : "")),
    ).toEqual([
      "begin",
      "select'm1'",
      "insert",
      "commit",
      "begin",
      "select'm2'",
      "insert",
      "commit",
    ]);
  });

  it("rolls back a failing file without a ledger row and stops", async () => {
    const dir = migrationsDir({
      "0001.sql": "select 'm1'",
      "0002.sql": "select 'm2' boom",
      "0003.sql": "select 'm3'",
    });
    fake.failOn = "boom";
    await expect(migrate({ connectionString: LOCAL, dir, log() {} })).rejects.toThrow(
      /0002.sql failed/,
    );
    expect(fake.queries).toContain("rollback");
    expect(ledgerRows()).toHaveLength(1);
    expect(ran().some((q) => q.includes("m3"))).toBe(false);
  });

  it("refuses a changed applied file before running any SQL", async () => {
    const dir = migrationsDir({ "0001.sql": "select 'm1' -- edited", "0002.sql": "select 'm2'" });
    fake.applied = [{ name: "0001.sql", checksum: checksum("select 'm1'") }];
    await expect(migrate({ connectionString: LOCAL, dir, log() {} })).rejects.toThrow(
      /changed.*0001.sql/,
    );
    expect(fake.queries).not.toContain("begin");
    expect(ran()).toEqual([]);
  });

  it("does nothing when every file is applied", async () => {
    const dir = migrationsDir({ "0001.sql": "select 'm1'" });
    fake.applied = [{ name: "0001.sql", checksum: checksum("select 'm1'") }];
    expect(await migrate({ connectionString: LOCAL, dir, log() {} })).toEqual([]);
    expect(fake.queries).not.toContain("begin");
  });

  it.skipIf(LIVE_REFS.length === 0)(
    "points a live address at API_PUBLIC_URL, records the original checksum, and refuses it unset",
    async () => {
      const liveRef = LIVE_REFS[0];
      const sql = `select 'https://${liveRef}.supabase.co/storage/v1/x'`;
      const dir = migrationsDir({ "0001.sql": sql });
      await expect(migrate({ connectionString: LOCAL, dir, log() {} })).rejects.toThrow(
        /live project/,
      );
      expect(fake.queries).not.toContain("begin");
      await migrate({
        connectionString: LOCAL,
        dir,
        apiPublicUrl: "https://api.example.org/",
        log() {},
      });
      expect(fake.queries).toContain("select 'https://api.example.org/storage/v1/x'");
      expect(fake.queries.some((q) => q.includes(liveRef) && q !== sql)).toBe(false);
    },
  );
});

describe("app.storage_url", () => {
  it("is set from STORAGE_PUBLIC_URL before the first migration and reads back after a full run", async () => {
    fake.queries = [];
    fake.applied = [];
    fake.settings = {};
    const dir = migrationsDir({ "0001.sql": "select 'm1'" });
    await migrate({
      connectionString: LOCAL,
      dir,
      storagePublicUrl: "https://api.example.org/storage/v1",
      log() {},
    });
    const alter = fake.queries.findIndex((q) => q.startsWith("alter database"));
    expect(alter).toBeGreaterThanOrEqual(0);
    expect(alter).toBeLessThan(fake.queries.indexOf("begin"));
    const client = new (await import("pg")).default.Client();
    const { rows } = await client.query("show app.storage_url");
    expect(rows[0]["app.storage_url"]).toBe("https://api.example.org/storage/v1");
  });

  it("is left alone when STORAGE_PUBLIC_URL is unset", async () => {
    fake.queries = [];
    fake.applied = [];
    await migrate({
      connectionString: LOCAL,
      dir: migrationsDir({ "0001.sql": "select 'm1'" }),
      log() {},
    });
    expect(fake.queries.some((q) => q.startsWith("alter database"))).toBe(false);
  });
});

describe("migrate-local", () => {
  it("orders migrations by file name and ignores other files", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mig-"));
    for (const f of ["0010_b.sql", "0002_a.sql", "notes.md", "0001_z.sql"])
      fs.writeFileSync(path.join(dir, f), "");
    expect(listMigrations(dir)).toEqual(["0001_z.sql", "0002_a.sql", "0010_b.sql"]);
  });

  it("applies what is missing and flags a changed applied file", () => {
    const files = [
      { name: "0001.sql", sql: "a" },
      { name: "0002.sql", sql: "b2" },
      { name: "0003.sql", sql: "c" },
    ];
    const applied = new Map([
      ["0001.sql", checksum("a")],
      ["0002.sql", checksum("b")],
    ]);
    const plan = planMigrations(files, applied);
    expect(plan.changed).toEqual(["0002.sql"]);
    expect(plan.pending.map((f) => f.name)).toEqual(["0003.sql"]);
    expect(planMigrations(files.slice(0, 1), applied)).toEqual({ pending: [], changed: [] });
  });

  it.each([
    "postgres://u:p@db.abcdefgh.supabase.co:5432/postgres",
    "postgres://u:p@aws-0-eu.pooler.supabase.com:6543/postgres",
    "postgres://u:p@DB.abc.SUPABASE.CO./postgres",
    "postgres://u:p@localhost/postgres?host=db.abc.supabase.co",
  ])("refuses the hosted address %s before connecting", async (url) => {
    expect(isHostedSupabase(url)).toBe(true);
    expect(() => refuseHosted(url)).toThrow(/hosted Supabase/);
    await expect(migrate({ connectionString: url, log() {} })).rejects.toThrow(/hosted Supabase/);
  });

  it.each([
    "postgres://postgres:p@db:5432/postgres",
    "postgresql://u@localhost/x",
    "postgres://u@supabase.example.org/x",
  ])("accepts the self-run address %s", (url) => {
    expect(isHostedSupabase(url)).toBe(false);
  });
});
