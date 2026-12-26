import { describe, expect, it } from "vitest";

import { builtOnlyForTests } from "./buildConstraint.js";
import { parseGo } from "./parser.js";

async function onlyForTests(...header: string[]): Promise<boolean> {
  const tree = await parseGo([...header, "", "package shop", ""].join("\n"));
  return builtOnlyForTests(tree.rootNode);
}

describe("builtOnlyForTests", () => {
  it.each([
    "//go:build test",
    "//go:build tests",
    "//go:build e2e",
    "//go:build integration",
    "//go:build integration_tests",
    "//go:build unittest",
    "//go:build test && linux",
    "//go:build linux && (unit || integration)",
    "//go:build !(!test || windows)",
    "// +build integration",
    "// +build e2e,linux test",
  ])("is true for %s", async (line) => {
    expect(await onlyForTests(line)).toBe(true);
  });

  it.each([
    "//go:build linux",
    "//go:build !test",
    "//go:build test || dev",
    "//go:build !integration && linux",
    "//go:build latest",
    "//go:build contest",
    "//go:build stripe_integration",
    "//go:build enterprise",
    "//go:build ignore",
    "//go:build test &&",
    "//go:build (test",
    "//go:build test $",
    "// +build test linux",
    "// Only for a test.",
  ])("is false for %s", async (line) => {
    expect(await onlyForTests(line)).toBe(false);
  });

  it("takes several older lines together, and ignores them beside a newer one", async () => {
    expect(await onlyForTests("// +build linux", "// +build test")).toBe(true);
    expect(await onlyForTests("//go:build linux", "// +build test")).toBe(
      false,
    );
  });

  it("reads a constraint under a license", async () => {
    expect(await onlyForTests("// Copyright.", "", "//go:build test")).toBe(
      true,
    );
  });
});
