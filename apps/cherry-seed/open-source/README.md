# open-source/

How Cherishly's open part becomes Cherry Seed, the open sample app. This folder is tooling; nothing
in it runs in the app. Only this file is exported.

- `manifest.json`: every tracked file is `open`, `closed` (Cherishly's logic) or `brand`
  (Cherishly's name, look and content). Patterns are root-anchored globs (`*` inside a path
  segment, `**` across segments); the most specific rule wins: an exact path over a glob, then
  more literal characters. Two equally specific rules that disagree are an error.
  **A new file that no rule covers stops the export: mark it in the pull request that adds it.**
  Directories such as `src/**` and `db/migrations/*.sql` are open, so an ordinary new source file
  or migration needs no mark.
- Stand-ins: a file Cherry Seed needs in another form is kept, finished, here and copied in place
  of its original; the export never rewrites a file. `db/open/migrations/<f>` replaces
  `db/migrations/<f>`, `db/open/tests/<f>` replaces `db/tests/<f>`, and
  `open-source/stand-ins/<path>` replaces `<path>`. A stand-in whose original is gone stops the
  export. Stand-ins of applied migrations are tested to differ from their originals only where
  they have to (`scripts/export-open.test.mjs`).
- Tests of the export: its unit tests, type check and lint must pass on their own. The Open Dating Protocol's
  check on GitHub runs them on every pull request there, so an export that breaks one cannot be merged. A test of a closed or
  Cherishly-only thing is marked `closed` in the manifest, with the reason. A test that only needs a
  setting gets it from the stand-in `src/test/setup.ts`, which sets the brand values and the app name
  the tests were written against, as an operator would. The tests of the functions (`bun run test:functions`)
  get theirs from `supabase/functions/_shared/test-brand.ts`. A test that needs people uses
  `src/test/made-up-state.ts`: the copy has no example profiles. `harness/eslint-suppressions.json` is a stand-in
  too: lint reads it, and it lists only what still applies in the copy.
- `scan-patterns.json`: the program's own leak patterns (live project ids, keys, tokens, closed
  names). The scan also runs gitleaks, pinned by version and checksum. Any hit stops the export
  with file, line and a shortened value. There is no exception list: a hit is cleared by marking
  the file closed or brand, by a stand-in, or by a change in Cherishly.
- `node scripts/db-chains.mjs [--chain cherishly|seed]` applies Cherishly's chain and Cherry Seed's
  chain (the exported migrations and tests, stand-ins in place) to a fresh Postgres in Docker and
  runs each chain's tests.
- `node scripts/export-open.mjs <target-checkout> [--dry-run]` runs from a clean checkout and writes
  `<target-checkout>/apps/cherry-seed/` (files no longer exported are removed; nothing else is
  touched; a root `node_modules/` is kept) with `EXPORTED_FROM` (commit, commit date, manifest hash,
  gitleaks version). It never commits or pushes.
