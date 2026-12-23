import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createStrictTestProject,
  createTestProject,
  testCompilerOptions,
} from "@suss/test-project";

import { createProjectWithoutTsconfig } from "./noTsconfigProject.js";
import { findNearestTsconfig, findSourceFiles } from "./sourceFolders.js";

describe("reading a project with no tsconfig", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-notsconfig-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function write(relative: string, contents = "export const x = 1;\n"): void {
    const full = path.join(dir, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, contents);
  }

  function names(root: string): string[] {
    return findSourceFiles(root)
      .map((f) => path.relative(root, f))
      .sort();
  }

  it("finds JavaScript and TypeScript alike", () => {
    write("src/a.ts");
    write("src/b.js");
    write("src/c.mjs");
    write("src/d.cjs");
    write("src/e.tsx");

    expect(names(dir)).toEqual([
      "src/a.ts",
      "src/b.js",
      "src/c.mjs",
      "src/d.cjs",
      "src/e.tsx",
    ]);
  });

  it("skips build output and dependencies", () => {
    write("src/a.ts");
    write("node_modules/pkg/index.js");
    write("dist/a.js");
    write("coverage/report.js");
    write(".hidden/a.ts");

    expect(names(dir)).toEqual(["src/a.ts"]);
  });

  it("skips a Python virtualenv, whose packages can ship JavaScript of their own", () => {
    write("scripts/notify.js");
    write("venv/lib/python3.11/site-packages/widgets/static/app.js");
    write("__pycache__/a.js");

    expect(names(dir)).toEqual(["scripts/notify.js"]);
  });

  it("leaves declaration files out, since they say nothing about behaviour", () => {
    write("src/a.ts");
    write("src/a.d.ts", "export declare const x: number;\n");

    expect(names(dir)).toEqual(["src/a.ts"]);
  });

  it("returns nothing for a directory that is not there", () => {
    expect(findSourceFiles(path.join(dir, "missing"))).toEqual([]);
  });

  it("loads what it finds into a Project", () => {
    write("src/a.ts");
    write("src/b.js", "export function b() { return 1; }\n");

    const { project, files } = createProjectWithoutTsconfig(dir);

    expect(files).toHaveLength(2);
    expect(project.getSourceFiles()).toHaveLength(2);
    // allowJs is on, so the .js file parses rather than being skipped.
    expect(
      project
        .getSourceFiles()
        .map((f) => path.basename(f.getFilePath()))
        .sort(),
    ).toEqual(["a.ts", "b.js"]);
  });

  it("parses a file whose syntax needs modern settings", () => {
    write("src/a.ts", "export const x = { a: 1 } satisfies { a: number };\n");

    const { project } = createProjectWithoutTsconfig(dir);
    expect(project.getSourceFiles()).toHaveLength(1);
  });
});

describe("findNearestTsconfig", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-nearest-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("finds one in the directory itself", () => {
    fs.writeFileSync(path.join(dir, "tsconfig.json"), "{}");
    expect(findNearestTsconfig(dir)).toBe(path.join(dir, "tsconfig.json"));
  });

  it("walks up to find one above", () => {
    fs.writeFileSync(path.join(dir, "tsconfig.json"), "{}");
    const nested = path.join(dir, "packages", "a", "src");
    fs.mkdirSync(nested, { recursive: true });

    expect(findNearestTsconfig(nested)).toBe(path.join(dir, "tsconfig.json"));
  });

  it("accepts a jsconfig, which is what a JavaScript project keeps", () => {
    fs.writeFileSync(path.join(dir, "jsconfig.json"), "{}");
    expect(findNearestTsconfig(dir)).toBe(path.join(dir, "jsconfig.json"));
  });

  it("accepts a tsconfig.base.json, which is what a monorepo root keeps", () => {
    fs.writeFileSync(path.join(dir, "tsconfig.base.json"), "{}");
    expect(findNearestTsconfig(dir)).toBe(path.join(dir, "tsconfig.base.json"));
  });

  it("prefers tsconfig.json over tsconfig.base.json beside it", () => {
    fs.writeFileSync(path.join(dir, "tsconfig.json"), "{}");
    fs.writeFileSync(path.join(dir, "tsconfig.base.json"), "{}");
    expect(findNearestTsconfig(dir)).toBe(path.join(dir, "tsconfig.json"));
  });

  it("does not walk up to a tsconfig.base.json above the start directory", () => {
    fs.writeFileSync(path.join(dir, "tsconfig.base.json"), "{}");
    const nested = path.join(dir, "fixtures", "one");
    fs.mkdirSync(nested, { recursive: true });

    expect(findNearestTsconfig(nested)).toBeNull();
  });

  it("prefers the nearer one", () => {
    fs.writeFileSync(path.join(dir, "tsconfig.json"), "{}");
    const nested = path.join(dir, "service");
    fs.mkdirSync(nested);
    fs.writeFileSync(path.join(nested, "tsconfig.json"), "{}");

    expect(findNearestTsconfig(nested)).toBe(
      path.join(nested, "tsconfig.json"),
    );
  });
});

describe("the options tests read fixture source with", () => {
  it("are the ones a codebase with no tsconfig gets", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-optioncheck-"));
    try {
      const { project } = createProjectWithoutTsconfig(dir);
      const production = project.getCompilerOptions();
      for (const [name, value] of Object.entries(testCompilerOptions)) {
        expect({ [name]: production[name] }).toEqual({ [name]: value });
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("are the same for the next test after one set its own", () => {
    for (const create of [createTestProject, createStrictTestProject]) {
      const before = create().getCompilerOptions();
      create().compilerOptions.set({
        baseUrl: "/",
        paths: { "*": ["types/*"] },
        strict: !before.strict,
      });
      expect(create().getCompilerOptions()).toEqual(before);
    }
  });
});
