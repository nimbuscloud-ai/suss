import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", body: "src/body/index.ts" },
  format: ["cjs", "esm"],
  dts: true,
  clean: true,
});
