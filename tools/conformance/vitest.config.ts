import { toolConfig } from "../../vitest.shared.js";

export default toolConfig({
  // A copy's beforeAll runs extract, check and three questions through
  // the built CLI, and a cold first extract loads the WASM grammars.
  testTimeout: 120_000,
  hookTimeout: 120_000,
  // Cap concurrent tests at 4 because each helper program spawns its own suss process.
  maxConcurrency: 4,
  // Nothing here imports a source file under test, so there is no
  // coverage to collect.
});
