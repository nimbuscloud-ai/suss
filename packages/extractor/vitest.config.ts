import { packageConfig } from "../../vitest.shared.js";

export default packageConfig({
  // The worktree tests start git several times each. They run past the
  // default 20 seconds when the whole repository's tests run at once.
  testTimeout: 180_000,
  coverageExclude: [
    // framework.ts is pure type declarations, no executable code to cover.
    "src/framework.ts",
    // Test code: it makes up the bodies that a test reads.
    "src/paths/__fixtures__/smallBodies.ts",
  ],
});
