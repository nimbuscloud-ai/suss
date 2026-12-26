import { packageConfig } from "../../../vitest.shared.js";

export default packageConfig({
  coverageExclude: [
    // Test code: it makes up the handlers that a test reads.
    "src/__fixtures__/randomHandlers.ts",
    // The interpreter random programs run in is test code, and covers Go that few of them write.
    "src/__fixtures__/random/**",
  ],
});
