#!/usr/bin/env node
// Applies db/migrations/*.sql to a Postgres database the operator runs (normally a
// self-hosted Supabase database). Each file not yet applied runs in its own
// transaction, in file order, together with its row in private.local_migrations
// (name, checksum). An applied file whose content changed is refused. Safe to rerun.
//
//   DATABASE_URL=postgres://… API_PUBLIC_URL=https://<your-api> \
//     STORAGE_PUBLIC_URL=https://<your-api>/storage/v1 node scripts/migrate-local.mjs
//
// The live project's address a migration names (the public address of a profile picture) is
// replaced by API_PUBLIC_URL when the file is applied; the checksum is of the file as it is in
// the repository. A file that still names a live project afterwards is refused.
//
// STORAGE_PUBLIC_URL, when set, becomes the database setting app.storage_url (alter database …
// set) before the first migration, for migrations that build a picture's public address from it.
//
// It never talks to a hosted Supabase project: see isHostedSupabase.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LIVE_REFS } from "./live-refs.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS_DIR = path.join(ROOT, "db", "migrations");

// Supabase's hosted API, database and pooler addresses all end in one of these.
const HOSTED_SUFFIXES = [".supabase.co", ".supabase.in", ".supabase.com"];

const JWT_RE = /eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{10,}/g;

function jwtRef(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    return typeof payload.ref === "string" ? payload.ref : null;
  } catch {
    return null;
  }
}

/** `sql` with each live project address pointing at `apiPublicUrl` (as harness/test-copy's rewriteMigration). */
export function rewriteLiveAddresses(sql, apiPublicUrl) {
  if (!apiPublicUrl) return sql;
  const base = apiPublicUrl.replace(/\/+$/, "");
  let out = sql;
  for (const ref of LIVE_REFS) {
    out = out.replace(new RegExp(`https?://${ref}\\.supabase\\.(co|in)`, "gi"), () => base);
  }
  return out;
}

/** Every way `text` still names a live project: a ref, or a key issued for one. */
export function liveReferences(text) {
  const found = [];
  for (const ref of LIVE_REFS) {
    if (text.toLowerCase().includes(ref)) found.push(`the ref ${ref}`);
  }
  for (const token of text.match(JWT_RE) ?? []) {
    if (LIVE_REFS.includes(jwtRef(token))) found.push("a key issued for a live project");
  }
  return found;
}

export function checksum(sql) {
  return createHash("sha256").update(sql).digest("hex");
}

/** The migration file names of `dir`, in the order they apply. */
export function listMigrations(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

/**
 * Splits `files` ({name, sql}, in order) against `applied` (a Map of name to the
 * checksum recorded). A file whose checksum differs from the recorded one is in
 * `changed`; the rest that are not applied are `pending`.
 */
export function planMigrations(files, applied) {
  const pending = [];
  const changed = [];
  for (const file of files) {
    const recorded = applied.get(file.name);
    if (recorded === undefined) pending.push(file);
    else if (recorded !== checksum(file.sql)) changed.push(file.name);
  }
  return { pending, changed };
}

/** Whether a connection string points at a hosted Supabase project. Throws on one that is not a URL. */
export function isHostedSupabase(connectionString) {
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error("DATABASE_URL is not a postgres:// connection URL");
  }
  const hosts = [url.hostname, ...url.searchParams.getAll("host")]
    .flatMap((h) => h.split(","))
    .map((h) => h.trim().toLowerCase().replace(/\.$/, ""));
  return hosts.some((h) =>
    HOSTED_SUFFIXES.some((suffix) => h.endsWith(suffix) || h === suffix.slice(1)),
  );
}

export function refuseHosted(connectionString) {
  if (isHostedSupabase(connectionString)) {
    throw new Error(
      "DATABASE_URL points at a hosted Supabase project. This migrator is for databases you run yourself; nothing was changed.",
    );
  }
}

async function appliedMap(client) {
  const { rows } = await client.query("select name, checksum from private.local_migrations");
  return new Map(rows.map((r) => [r.name, r.checksum]));
}

export async function migrate({
  connectionString,
  apiPublicUrl,
  storagePublicUrl,
  dir = MIGRATIONS_DIR,
  log,
}) {
  refuseHosted(connectionString);
  const files = listMigrations(dir).map((name) => ({
    name,
    sql: fs.readFileSync(path.join(dir, name), "utf8"),
  }));
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    // One migrator at a time; the lock is released when the session ends.
    await client.query("select pg_advisory_lock(hashtext('cherishly.local_migrations'))");
    await client.query("create schema if not exists private");
    await client.query(
      `create table if not exists private.local_migrations (
         name text primary key,
         checksum text not null,
         applied_at timestamptz not null default now()
       )`,
    );
    if (storagePublicUrl) {
      const { rows } = await client.query("select current_database() as db");
      await client.query(
        `alter database ${client.escapeIdentifier(rows[0].db)} set app.storage_url = ${client.escapeLiteral(storagePublicUrl)}`,
      );
      // The alter reaches new sessions only; this one needs it too.
      await client.query("select set_config('app.storage_url', $1, false)", [storagePublicUrl]);
    }
    const { pending, changed } = planMigrations(files, await appliedMap(client));
    if (changed.length) {
      throw new Error(
        `Applied migration(s) changed since they ran, refusing to continue: ${changed.join(", ")}`,
      );
    }
    // Every pending file is rewritten and checked before the first one runs.
    for (const file of pending) {
      file.runnable = rewriteLiveAddresses(file.sql, apiPublicUrl);
      const left = liveReferences(file.runnable);
      if (left.length) {
        throw new Error(
          `Migration ${file.name} still names a live project (${left.join(", ")}); set API_PUBLIC_URL to your own API address. Nothing was applied`,
        );
      }
    }
    for (const file of pending) {
      try {
        await client.query("begin");
        await client.query(file.runnable);
        await client.query(
          "insert into private.local_migrations (name, checksum) values ($1, $2)",
          [file.name, checksum(file.sql)],
        );
        await client.query("commit");
      } catch (error) {
        await client.query("rollback").catch(() => {});
        throw new Error(`Migration ${file.name} failed: ${error.message}`);
      }
      log(`applied ${file.name}`);
    }
    log(pending.length ? `${pending.length} applied` : "nothing to apply");
    return pending.map((f) => f.name);
  } finally {
    await client.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("DATABASE_URL is not set.");
    process.exit(1);
  }
  try {
    await migrate({
      connectionString,
      apiPublicUrl: process.env.API_PUBLIC_URL,
      storagePublicUrl: process.env.STORAGE_PUBLIC_URL,
      log: (line) => console.log(line),
    });
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
