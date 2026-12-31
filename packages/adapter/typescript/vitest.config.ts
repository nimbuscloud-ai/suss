import fs from "node:fs";
import path from "node:path";

import { packageConfig } from "../../../vitest.shared.js";

/**
 * Tests that call `vi.mock(...)` need module isolation: under `isolate: false`,
 * a module already loaded by an earlier file in the same worker (such as
 * `adapter.ts` importing `./version.js`) is not re-evaluated when a later file
 * mocks one of its imports. Scanning keeps any newly added `vi.mock` test isolated
 * automatically while the rest of the suite stays fast.
 */
function mockedTestFiles(rootDir: string, dir = "src"): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(path.join(rootDir, dir), {
    withFileTypes: true,
  })) {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...mockedTestFiles(rootDir, rel));
    } else if (
      entry.name.endsWith(".test.ts") &&
      /\bvi\.mock\s*\(/.test(fs.readFileSync(path.join(rootDir, rel), "utf8"))
    ) {
      found.push(rel);
    }
  }
  return found.sort();
}

const mocked = mockedTestFiles(import.meta.dirname);

export default packageConfig({
  // Each project below defines its own `include`; clearing the root list keeps
  // `extends: true` from concatenating `src/**/*.test.ts` into the `mocked` project.
  include: [],
  testTimeout: 90_000,
  setupFiles: ["./src/__fixtures__/setup.ts"],
  projects: [
    {
      extends: true,
      test: {
        name: "shared",
        include: ["src/**/*.test.ts"],
        exclude: mocked,
        isolate: false,
      },
    },
    {
      extends: true,
      test: {
        name: "mocked",
        include: mocked,
        isolate: true,
      },
    },
  ],
  thresholds: {
    lines: 76,
    // Defensive recognizer-dispatch branches (try/catch + null
    // returns + scope-skip) are by nature hard to hit from normal
    // tests. 70% covers everything else meaningfully.
    branches: 70,
    statements: 76,
  },
});
