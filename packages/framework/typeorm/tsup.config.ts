import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["cjs", "esm"],
  dts: true,
  clean: true,
  // dataSourceType.ts passes `import.meta.url` to createRequire, and it's
  // empty in a cjs build without this.
  shims: true,
});
