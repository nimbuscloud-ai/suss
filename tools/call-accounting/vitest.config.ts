import { toolConfig } from "../../vitest.shared.js";

export default toolConfig({
  // The self-run parses every TypeScript file this workspace ships. That
  // takes about 65 seconds in a pull request's checks, and up to 165 on the
  // smaller machine of the Release workflow, beside other tests.
  testTimeout: 400_000,
});
