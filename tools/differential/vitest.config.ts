import { toolConfig } from "../../vitest.shared.js";

export default toolConfig({
  // Property-based extraction runs build a fresh ts-morph project per
  // generated program; give the fuzz suites generous headroom.
  testTimeout: 120_000,
});
