import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/ast.ts", "src/adapterOps.ts"],
  format: ["cjs", "esm"],
  dts: true,
  clean: true,
});
