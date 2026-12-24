import { toolConfig } from "../../vitest.shared.js";

export default toolConfig({
  // Each pattern runs suss at N=1, N, and 4N; keep every pattern under one minute.
  testTimeout: 60_000,
  hookTimeout: 60_000,
  // On 4-vCPU CI, running 2 patterns concurrently keeps the whole suite under 2 minutes
  // while leaving 2 vCPUs idle so child CPU times stay isolated.
  maxConcurrency: process.env.CI ? 2 : 1,
});
