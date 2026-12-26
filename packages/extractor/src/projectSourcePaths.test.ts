import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  filesOfOneProject,
  isProjectSourcePath,
  PROJECT_WALK_DEPTH,
  sourceOfBundle,
} from "./projectSourcePaths.js";

describe("isProjectSourcePath", () => {
  it("counts a file the application is made of", () => {
    expect(isProjectSourcePath("src/api/orders.ts")).toBe(true);
    expect(isProjectSourcePath("lib/orders_client.rb")).toBe(true);
  });

  it("leaves out build scripts, tooling, config and tests", () => {
    for (const relative of [
      "scripts/fetch-local-schema.cjs",
      "tools/release.ts",
      "config/initializers/orders.rb",
      "src/__tests__/orders.ts",
      "src/orders.test.ts",
      "spec/orders_spec.rb",
      "tests/test_orders.py",
      "orders/routes_test.go",
      "vite.config.ts",
      "src/orders.d.ts",
      "public/vendor.min.js",
      "app/javascript/application-bundle.js",
      "dist/index.js",
      "coverage/lcov-report/prettify.js",
    ]) {
      expect(isProjectSourcePath(relative), relative).toBe(false);
    }
  });
});

describe("sourceOfBundle", () => {
  it("takes the bundler's part out of the name", () => {
    expect(sourceOfBundle("web/server.min.js")).toBe("web/server.js");
    expect(sourceOfBundle("web/app-bundle.mjs")).toBe("web/app.mjs");
    expect(sourceOfBundle("web/admin.js")).toBeNull();
  });
});

describe("filesOfOneProject", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-one-project-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const filesFor = (written: readonly string[]): string[] => {
    for (const relative of written) {
      const file = path.join(dir, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "");
    }
    return [...filesOfOneProject(dir, ["package.json"])]
      .map((file) => path.relative(dir, file))
      .sort();
  };

  it("stops at a folder that is a project of its own", () => {
    expect(
      filesFor([
        "package.json",
        "src/app.js",
        "web/package.json",
        "web/src/page.js",
        "tests/app.js",
      ]),
    ).toEqual(["package.json", "src/app.js"]);
  });

  it("goes into the projects below when the caller reads them as one", () => {
    filesFor(["go.work", "api/go.mod", "api/routes.go"]);

    const read = [...filesOfOneProject(dir, [])];
    expect(read.map((file) => path.relative(dir, file)).sort()).toEqual([
      "api/go.mod",
      "api/routes.go",
      "go.work",
    ]);
  });

  it("finds nothing in a folder that can't be listed", () => {
    expect([...filesOfOneProject(path.join(dir, "missing"), [])]).toEqual([]);
  });

  it("goes a fixed number of folders down", () => {
    const below = (folders: number): string =>
      [...Array<string>(folders).fill("a"), "app.js"].join("/");

    expect(
      filesFor([below(PROJECT_WALK_DEPTH), below(PROJECT_WALK_DEPTH + 1)]),
    ).toEqual([below(PROJECT_WALK_DEPTH)]);
  });
});
