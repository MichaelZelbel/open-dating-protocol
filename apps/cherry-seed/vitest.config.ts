import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { wasmBytes } from "./vite.wasm-bytes";

export default defineConfig({
  plugins: [react(), wasmBytes()],
  test: {
    environment: "jsdom",
    globals: true,
    // Leave CPU capacity for export subprocesses and concurrent factory checks.
    maxWorkers: 2,
    // On a busy computer the slowest tests (random results, the export) need more than the usual 5 seconds.
    testTimeout: 20_000,
    setupFiles: ["./src/test/setup.ts"],
    include: [
      "src/**/*.{test,spec}.{ts,tsx}",
      "harness/test-copy/**/*.test.mjs",
      "scripts/**/*.test.mjs",
    ],
  },
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
});
