import { packageConfig } from "../../../vitest.shared.js";

export default packageConfig({
  coverageExclude: [
    // Test code: it makes up the handlers that a test reads.
    "src/__fixtures__/randomHandlers.ts",
  ],
});
