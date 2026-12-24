import { readFile } from "node:fs/promises";
import type { Plugin } from "vite";

// `import x from "pkg/file.wasm?bytes"` gives the file as a base64 string. The bundler's own wasm
// handling cannot serve the card renderer in the dev server and the build alike, and the card
// route decodes the bytes itself. The module is virtual so that no loader (the test runner
// included) takes the file for a dependency to be imported as it is.
export function wasmBytes(): Plugin {
  const suffix = "?bytes";
  const prefix = "virtual:wasm-bytes/";
  const files = new Map<string, string>();
  return {
    name: "wasm-bytes",
    enforce: "pre",
    async resolveId(id, importer, options) {
      if (!id.endsWith(suffix)) return null;
      const resolved = await this.resolve(id.slice(0, -suffix.length), importer, options);
      if (!resolved) return null;
      const virtual = `${prefix}${files.size}.js`;
      files.set(virtual, resolved.id);
      return virtual;
    },
    async load(id) {
      const file = files.get(id);
      if (!file) return null;
      const bytes = await readFile(file);
      return `export default ${JSON.stringify(bytes.toString("base64"))};`;
    },
  };
}
