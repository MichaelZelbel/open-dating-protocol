// See wasmBytes() in vite.wasm-bytes.ts: a .wasm file as a base64 string.
declare module "*.wasm?bytes" {
  const base64: string;
  export default base64;
}
