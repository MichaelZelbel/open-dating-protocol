// The tests of the edge functions: `node scripts/test-functions.mjs [function ...]`. Deno comes with it, pinned.
//
// Each folder runs with its own deno.json, because the functions are deployed with the versions named there;
// the shared code has none and takes odp-managed's. The tests may reach this computer and nothing else, so
// none of them can touch a live project.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const DENO = "deno@2.9.5";
const FUNCTIONS = "supabase/functions";
process.chdir(path.join(import.meta.dirname, ".."));

const wanted = process.argv.slice(2);
const folders = fs
  .readdirSync(FUNCTIONS, { withFileTypes: true })
  .filter((d) => d.isDirectory() && (wanted.length === 0 || wanted.includes(d.name)))
  .map((d) => d.name)
  .filter((name) => fs.readdirSync(`${FUNCTIONS}/${name}`).some((f) => f.endsWith(".test.ts")));
const unknown = wanted.filter((name) => !folders.includes(name));
if (unknown.length || folders.length === 0) {
  console.error(`No tests in ${FUNCTIONS} for: ${unknown.join(", ") || "any function"}`);
  process.exit(2);
}

function run(name) {
  const own = `${FUNCTIONS}/${name}/deno.json`;
  const args = [
    // the package by name: started from another npx (as bun can be), npx would take over that one's package
    ...["--yes", `--package=${DENO}`, "--", "deno", "test", "--no-lock"],
    ...["--allow-env", `--allow-read=${FUNCTIONS}`, "--allow-net=127.0.0.1"],
    `--config=${fs.existsSync(own) ? own : `${FUNCTIONS}/odp-managed/deno.json`}`,
    `--preload=${FUNCTIONS}/_shared/test-brand.ts`,
    `${FUNCTIONS}/${name}/`,
  ];
  return new Promise((resolve) => {
    // npx is a .cmd file on Windows, which only a shell can start; no argument comes from outside
    const child = spawn("npx", args, {
      shell: process.platform === "win32",
      env: { ...process.env, NO_COLOR: "1" },
    });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    child.on("error", (error) => resolve({ name, code: 1, out: String(error) }));
    child.on("close", (code) => resolve({ name, code: code ?? 1, out }));
  });
}

let passed = 0;
let failed = false;
for (const { name, code, out } of await Promise.all(folders.map(run))) {
  passed += Number(/(\d+) passed/.exec(out)?.[1] ?? 0);
  if (code !== 0) {
    failed = true;
    console.log(`== ${name}\n${out}`);
  } else console.log(`ok ${name}`);
}
console.log(`Tests  ${passed} passed`);
process.exit(failed ? 1 : 0);
