import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/projectFiles.ts"],
  format: ["cjs", "esm"],
  dts: true,
  clean: true,
  // The grammar loader finds grammar/tree-sitter-rust.wasm from
  // `import.meta.url`, which is empty in a cjs bundle without the shim.
  shims: true,
});
