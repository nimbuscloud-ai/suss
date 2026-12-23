// What every workspace package's vitest.config.ts starts from. A package whose
// coverage has a floor calls packageConfig. The tools and plugins call
// toolConfig, which only prints it.

import {
  defineConfig,
  type TestUserConfig,
  type ViteUserConfig,
} from "vitest/config";

type Coverage = NonNullable<TestUserConfig["coverage"]>;
type Thresholds = NonNullable<Coverage["thresholds"]>;

// A test that extracts a fixture takes 5 to 7 seconds on a slow CI runner,
// which is past vitest's default of 5.
const TEST_TIMEOUT_MS = 20_000;

const DEFAULT_THRESHOLDS: Thresholds = {
  lines: 80,
  functions: 80,
  branches: 75,
  statements: 80,
};

const COVERAGE = {
  // The v8 provider counts every script in the worker, TypeScript's compiler
  // among them, which tripled the time of an extraction. Istanbul counts only
  // the files in `include`.
  provider: "istanbul",
  // CI commits every coverage-summary.json it finds, and a tool has no floor
  // to compare one with.
  reporter: ["text"],
  include: ["src/**/*.ts"],
  exclude: ["**/*.test.ts", "**/dist/**", "**/*.config.ts"],
} satisfies Coverage;

interface PackageOptions extends Omit<TestUserConfig, "coverage"> {
  // Replaces single numbers in the default thresholds. A file path as a key
  // adds a floor for that file.
  thresholds?: Thresholds;
  // Added to the files coverage already leaves out.
  coverageExclude?: string[];
}

export function toolConfig(test: TestUserConfig = {}): ViteUserConfig {
  return defineConfig({
    test: {
      include: ["src/**/*.test.ts"],
      testTimeout: TEST_TIMEOUT_MS,
      // A setup hook that loads a module fresh can take as long as a test.
      // With isolate off, one that times out leaves that module half loaded
      // for the next file in the worker, which then fails on an import.
      hookTimeout: test.testTimeout ?? TEST_TIMEOUT_MS,
      coverage: COVERAGE,
      ...test,
    },
  });
}

export function packageConfig(options: PackageOptions = {}): ViteUserConfig {
  const { thresholds, coverageExclude = [], ...test } = options;
  return toolConfig({
    ...test,
    coverage: {
      ...COVERAGE,
      reporter: ["text", "json-summary"],
      exclude: [...COVERAGE.exclude, ...coverageExclude],
      thresholds: { ...DEFAULT_THRESHOLDS, ...thresholds },
    },
  });
}
