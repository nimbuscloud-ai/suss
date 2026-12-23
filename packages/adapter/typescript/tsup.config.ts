import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/projectFiles.ts"],
  format: ["cjs", "esm"],
  dts: true,
  clean: true,
  // compiler.ts passes `import.meta.url` to createRequire, and it's
  // empty in a cjs build without this.
  shims: true,
});
