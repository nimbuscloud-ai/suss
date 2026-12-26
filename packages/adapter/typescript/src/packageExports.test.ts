// packageExports.test.ts: resolver + discovery handler tests for
// the packageExports pack variant.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Project } from "ts-morph";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { boundaryKey } from "@suss/behavioral-ir";

import { createTypeScriptAdapter } from "./adapter.js";
import { clearPackageExportsCache, discoverUnits } from "./discovery/index.js";
import { ResolutionStore } from "./facts/store.js";
import { resolvePackageExports } from "./packageExports.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { DiscoveryPattern, PatternPack, RunUnread } from "@suss/extractor";

// ---------------------------------------------------------------------------
// Fixture builder
// ---------------------------------------------------------------------------

interface FixtureFile {
  relPath: string;
  content: string;
}

function writeFixturePackage(files: FixtureFile[]): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-pkgexp-"));
  for (const f of files) {
    const abs = path.join(root, f.relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, f.content, "utf8");
  }
  return root;
}

function cleanup(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Resolver
// ---------------------------------------------------------------------------

describe("resolvePackageExports", () => {
  let root: string | null = null;

  afterEach(() => {
    if (root !== null) {
      cleanup(root);
      root = null;
    }
  });

  it("resolves root export via the `exports` field with `types` condition", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: {
            ".": {
              types: "./dist/index.d.ts",
              import: "./dist/index.js",
            },
          },
        }),
      },
      { relPath: "src/index.ts", content: "export const foo = () => 1;" },
    ]);

    const result = resolvePackageExports(path.join(root, "package.json"));
    expect(result.packageName).toBe("@ex/lib");
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].subPath).toBe(".");
    expect(result.entries[0].exportPathPrefix).toEqual([]);
    expect(result.entries[0].sourceFile).toBe(path.join(root, "src/index.ts"));
    expect(result.warnings).toHaveLength(0);
  });

  it("resolves sub-path export and records prefix", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: {
            ".": { types: "./dist/index.d.ts" },
            "./schemas": { types: "./dist/schemas.d.ts" },
          },
        }),
      },
      { relPath: "src/index.ts", content: "export const foo = () => 1;" },
      { relPath: "src/schemas.ts", content: "export const bar = () => 2;" },
    ]);

    const result = resolvePackageExports(path.join(root, "package.json"));
    expect(result.entries).toHaveLength(2);
    const schemas = result.entries.find((e) => e.subPath === "schemas");
    expect(schemas).toBeDefined();
    expect(schemas?.exportPathPrefix).toEqual(["schemas"]);
  });

  it("falls back to `types`/`main` when no `exports` field", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          types: "./dist/index.d.ts",
          main: "./dist/index.cjs",
        }),
      },
      { relPath: "src/index.ts", content: "export const foo = () => 1;" },
    ]);

    const result = resolvePackageExports(path.join(root, "package.json"));
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].subPath).toBe(".");
  });

  it.each([
    [{ main: "index.js" }, ["index.js"], "index.js"],
    [{ main: "./lib/index.cjs" }, ["lib/index.cjs"], "lib/index.cjs"],
    [{ main: "lib/index" }, ["lib/index.js"], "lib/index.js"],
    [
      { types: "index.d.ts", main: "index.js" },
      ["index.d.ts", "index.js"],
      "index.js",
    ],
    [
      { main: "dist/index.js" },
      ["dist/index.js", "src/index.mjs"],
      "src/index.mjs",
    ],
    [{ main: "index.js" }, ["index.js", "index.ts"], "index.ts"],
  ])(
    "finds the source of a package with %j and the files %j",
    (fields, files, source) => {
      root = writeFixturePackage([
        {
          relPath: "package.json",
          content: JSON.stringify({ name: "@acme/lib", ...fields }),
        },
        ...files.map((relPath) => ({ relPath, content: "" })),
      ]);

      const { entries } = resolvePackageExports(
        path.join(root, "package.json"),
      );

      expect(entries.map((entry) => entry.sourceFile)).toEqual([
        path.join(root, source),
      ]);
    },
  );

  it("warns on pattern exports and unresolvable sub-paths", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: {
            "./utils/*": { types: "./dist/utils/*.d.ts" },
            "./missing": { types: "./dist/nope.d.ts" },
          },
        }),
      },
    ]);

    const result = resolvePackageExports(path.join(root, "package.json"));
    expect(result.entries).toHaveLength(0);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings.some((w) => w.includes("pattern export"))).toBe(
      true,
    );
  });

  it("accepts string-valued exports entries", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: "./dist/index.d.ts",
        }),
      },
      { relPath: "src/index.ts", content: "export const foo = () => 1;" },
    ]);

    const result = resolvePackageExports(path.join(root, "package.json"));
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].subPath).toBe(".");
  });

  it.each([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"])(
    "resolves dist/body.js to src/body/index%s",
    (ext) => {
      root = writeFixturePackage([
        {
          relPath: "package.json",
          content: JSON.stringify({
            name: "@ex/lib",
            exports: { "./body": "./dist/body.js" },
          }),
        },
        {
          relPath: `src/body/index${ext}`,
          content: "export const parseBody = () => 1;",
        },
      ]);

      const result = resolvePackageExports(path.join(root, "package.json"));
      expect(result.entries).toHaveLength(1);
      expect(result.entries[0].subPath).toBe("body");
      expect(result.entries[0].exportPathPrefix).toEqual(["body"]);
      expect(result.entries[0].sourceFile).toBe(
        path.join(root, `src/body/index${ext}`),
      );
      expect(result.unresolved).toEqual([]);
      expect(result.warnings).toEqual([]);
    },
  );

  it("prefers src/body.ts over src/body/index.ts when both exist", () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: { "./body": "./dist/body.js" },
        }),
      },
      { relPath: "src/body.ts", content: "export const direct = () => 1;" },
      {
        relPath: "src/body/index.ts",
        content: "export const folder = () => 2;",
      },
    ]);

    const result = resolvePackageExports(path.join(root, "package.json"));
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].sourceFile).toBe(path.join(root, "src/body.ts"));
  });

  it("resolves index-backed entries across exports conditions (import, require, types), nested conditions, and main", () => {
    const pkgRoot = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          bin: { "ex-cli": "./dist/cli.js" },
          exports: {
            ".": {
              types: "./dist/root.d.ts",
              import: "./dist/root.js",
              require: "./dist/root.cjs",
            },
            "./import-only": { import: "./dist/imp.mjs" },
            "./require-only": { require: "./dist/req.cjs" },
            "./types-only": { types: "./dist/typ.d.mts" },
            "./nested": {
              import: {
                types: "./dist/nest.d.ts",
                default: "./dist/nest.js",
              },
              require: {
                types: "./dist/nest.d.cts",
                default: "./dist/nest.cjs",
              },
            },
            "./package.json": "./package.json",
          },
        }),
      },
      { relPath: "src/root/index.ts", content: "export const r = () => 1;" },
      { relPath: "src/imp/index.ts", content: "export const i = () => 2;" },
      { relPath: "src/req/index.ts", content: "export const q = () => 3;" },
      { relPath: "src/typ/index.mts", content: "export const t = () => 4;" },
      { relPath: "src/nest/index.ts", content: "export const n = () => 5;" },
    ]);
    root = pkgRoot;

    const result = resolvePackageExports(path.join(pkgRoot, "package.json"));
    expect(
      result.entries.map((entry) => [
        entry.subPath,
        path.relative(pkgRoot, entry.sourceFile),
      ]),
    ).toEqual([
      [".", "src/root/index.ts"],
      ["import-only", "src/imp/index.ts"],
      ["require-only", "src/req/index.ts"],
      ["types-only", "src/typ/index.mts"],
      ["nested", "src/nest/index.ts"],
    ]);
    expect(result.unresolved).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("resolves index-backed main and top-level conditional exports, and ignores bin-only manifests", () => {
    root = writeFixturePackage([
      {
        relPath: "main-pkg/package.json",
        content: JSON.stringify({
          name: "@ex/main-pkg",
          main: "./dist/body.js",
          bin: "./dist/cli.js",
        }),
      },
      {
        relPath: "main-pkg/src/body/index.ts",
        content: "export const mainFn = () => 1;",
      },
      {
        relPath: "cond-pkg/package.json",
        content: JSON.stringify({
          name: "@ex/cond-pkg",
          exports: {
            import: "./dist/entry.js",
            require: "./dist/entry.cjs",
            types: "./dist/entry.d.ts",
          },
        }),
      },
      {
        relPath: "cond-pkg/src/entry/index.ts",
        content: "export const condFn = () => 2;",
      },
      {
        relPath: "bin-pkg/package.json",
        content: JSON.stringify({
          name: "@ex/bin-pkg",
          bin: { cli: "./dist/cli.js" },
        }),
      },
    ]);

    const mainRes = resolvePackageExports(
      path.join(root, "main-pkg/package.json"),
    );
    expect(mainRes.entries.map((e) => e.sourceFile)).toEqual([
      path.join(root, "main-pkg/src/body/index.ts"),
    ]);
    expect(mainRes.unresolved).toEqual([]);

    const condRes = resolvePackageExports(
      path.join(root, "cond-pkg/package.json"),
    );
    expect(condRes.entries.map((e) => e.sourceFile)).toEqual([
      path.join(root, "cond-pkg/src/entry/index.ts"),
    ]);
    expect(condRes.unresolved).toEqual([]);

    const binRes = resolvePackageExports(
      path.join(root, "bin-pkg/package.json"),
    );
    expect(binRes.entries).toEqual([]);
    expect(binRes.unresolved).toEqual([]);
  });

  it("records unresolved entries for missing sources, pattern exports, and empty conditions", () => {
    root = writeFixturePackage([
      {
        relPath: "exports-missing/package.json",
        content: JSON.stringify({
          name: "@ex/missing-exports",
          exports: {
            "./body": "./dist/body.js",
            "./*": "./dist/*.js",
            "./empty": {},
            "./private": null,
            "./package.json": "./package.json",
          },
        }),
      },
      {
        relPath: "main-missing/package.json",
        content: JSON.stringify({
          name: "@ex/missing-main",
          main: "./dist/entry.js",
        }),
      },
    ]);

    const exportsRes = resolvePackageExports(
      path.join(root, "exports-missing/package.json"),
    );
    expect(exportsRes.entries).toEqual([]);
    expect(exportsRes.unresolved).toEqual([
      {
        subPath: "body",
        entry: "./body",
        reason:
          'suss found no source file for the "./body" entry ("./dist/body.js")',
      },
      {
        subPath: "*",
        entry: "./*",
        reason: 'suss doesn\'t read an entry with a pattern ("./*")',
      },
      {
        subPath: "empty",
        entry: "./empty",
        reason: 'the "./empty" entry has no target path suss can read',
      },
    ]);

    const mainRes = resolvePackageExports(
      path.join(root, "main-missing/package.json"),
    );
    expect(mainRes.entries).toEqual([]);
    expect(mainRes.unresolved).toEqual([
      {
        subPath: ".",
        entry: "main",
        reason:
          'suss found no source file for the "main" entry ("./dist/entry.js")',
      },
    ]);
  });

  it("prefers the `source` condition and falls through to other conditions such as `node` and `browser` in written order", () => {
    const pkgRoot = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/conditions",
          exports: {
            "./from-source": {
              source: "./lib/custom.ts",
              types: "./dist/other.d.ts",
              import: "./dist/other.js",
            },
            "./node-nested": {
              node: { import: "./dist/nodeOnly.js" },
            },
            "./browser-only": {
              browser: "./dist/web.js",
            },
            "./ordered": {
              browser: "./dist/first.js",
              node: "./dist/second.js",
            },
          },
        }),
      },
      { relPath: "lib/custom.ts", content: "export const a = () => 1;" },
      { relPath: "src/other.ts", content: "export const wrong = () => 0;" },
      {
        relPath: "src/nodeOnly/index.ts",
        content: "export const b = () => 2;",
      },
      { relPath: "src/web/index.ts", content: "export const c = () => 3;" },
      { relPath: "src/first.ts", content: "export const d = () => 4;" },
      { relPath: "src/second.ts", content: "export const e = () => 5;" },
    ]);
    root = pkgRoot;

    const result = resolvePackageExports(path.join(pkgRoot, "package.json"));
    expect(
      result.entries.map((entry) => [
        entry.subPath,
        path.relative(pkgRoot, entry.sourceFile),
      ]),
    ).toEqual([
      ["from-source", "lib/custom.ts"],
      ["node-nested", "src/nodeOnly/index.ts"],
      ["browser-only", "src/web/index.ts"],
      ["ordered", "src/first.ts"],
    ]);
    expect(result.unresolved).toEqual([]);
  });

  it("resolves fallback target lists in order", () => {
    const pkgRoot = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lists",
          exports: {
            "./first-wins": ["./dist/a.js", "./dist/b.js"],
            "./fallback": ["./dist/missing.js", "./dist/b.js"],
          },
        }),
      },
      { relPath: "src/a/index.ts", content: "export const a = () => 1;" },
      { relPath: "src/b/index.ts", content: "export const b = () => 2;" },
    ]);
    root = pkgRoot;

    const result = resolvePackageExports(path.join(pkgRoot, "package.json"));
    expect(
      result.entries.map((entry) => [
        entry.subPath,
        path.relative(pkgRoot, entry.sourceFile),
      ]),
    ).toEqual([
      ["first-wins", "src/a/index.ts"],
      ["fallback", "src/b/index.ts"],
    ]);
    expect(result.unresolved).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Discovery handler
// ---------------------------------------------------------------------------

describe("discoverPackageExports", () => {
  let root: string | null = null;

  beforeEach(() => {
    clearPackageExportsCache();
  });

  afterEach(() => {
    if (root !== null) {
      cleanup(root);
      root = null;
    }
    clearPackageExportsCache();
  });

  function runDiscovery(pkgJsonPath: string) {
    const project = new Project({ useInMemoryFileSystem: false });
    // Add the resolved source file to the project explicitly rather
    // than letting the project walk the tree, keeps the test
    // hermetic and ensures getFilePath() matches the resolver output.
    const { entries } = resolvePackageExports(pkgJsonPath);
    const sources = entries.map((e) =>
      project.addSourceFileAtPath(e.sourceFile),
    );
    const pattern: DiscoveryPattern = {
      kind: "library",
      match: { type: "packageExports", packageJsonPath: pkgJsonPath },
    };
    return {
      units: sources.flatMap((sf) =>
        discoverUnits(sf, [pattern], new ResolutionStore()),
      ),
      entries,
    };
  }

  it("emits one unit per exported function with `library` kind", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: { ".": { types: "./dist/index.d.ts" } },
        }),
      },
      {
        relPath: "src/index.ts",
        content: `
          export function foo() { return 1; }
          export const bar = () => 2;
          export const notAFunction = 42;
        `,
      },
    ]);

    const { units } = runDiscovery(path.join(root, "package.json"));
    expect(units.map((u) => u.name).sort()).toEqual(["bar", "foo"]);
    expect(units.every((u) => u.kind === "library")).toBe(true);
  });

  it("reads an export a project wrapper builds at the function the wrapper was handed", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: { ".": { types: "./dist/index.d.ts" } },
        }),
      },
      {
        relPath: "src/index.ts",
        content: [
          "declare function libraryWrap<T>(fn: T): T;",
          "function withLogging(fn: (id: string) => Promise<number>) {",
          "  return async (id: string) => {",
          "    return fn(id);",
          "  };",
          "}",
          "export const listOrders = withLogging(async (id: string) => {",
          "  return id.length;",
          "});",
          "export const fromLibrary = libraryWrap(async () => 1);",
          "export const sorted = [3, 1].sort((a, b) => a - b);",
        ].join("\n"),
      },
    ]);

    const { units } = runDiscovery(path.join(root, "package.json"));
    expect(units.map((u) => u.name)).toEqual(["listOrders"]);
    expect(units[0]?.func?.getStartLineNumber()).toBe(7);
  });

  it("reads a package.json again once it changes", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: { ".": { types: "./dist/index.d.ts" } },
        }),
      },
      { relPath: "src/index.ts", content: "export function foo() {}" },
      { relPath: "src/schemas.ts", content: "export function bar() {}" },
    ]);
    const packageJsonPath = path.join(root, "package.json");

    expect(runDiscovery(packageJsonPath).units.map((u) => u.name)).toEqual([
      "foo",
    ]);

    // Nothing clears the cache here. A long-lived process reading a
    // package.json that has since been rewritten has to see the change.
    fs.writeFileSync(
      packageJsonPath,
      JSON.stringify({
        name: "@ex/lib",
        exports: { "./schemas": { types: "./dist/schemas.d.ts" } },
      }),
      "utf8",
    );

    expect(runDiscovery(packageJsonPath).units.map((u) => u.name)).toEqual([
      "bar",
    ]);
  });

  it("records packageExportInfo with package + exportPath", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: {
            ".": { types: "./dist/index.d.ts" },
            "./schemas": { types: "./dist/schemas.d.ts" },
          },
        }),
      },
      { relPath: "src/index.ts", content: "export function foo() {}" },
      { relPath: "src/schemas.ts", content: "export function bar() {}" },
    ]);

    const { units } = runDiscovery(path.join(root, "package.json"));

    const foo = units.find((u) => u.name === "foo");
    expect(foo?.packageExportInfo).toEqual({
      packageName: "@ex/lib",
      exportPath: ["foo"],
    });

    const bar = units.find((u) => u.name === "bar");
    expect(bar?.packageExportInfo).toEqual({
      packageName: "@ex/lib",
      exportPath: ["schemas", "bar"],
    });
  });

  it("follows barrel re-exports (`export * from` and `export { A as B } from`)", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: { ".": { types: "./dist/index.d.ts" } },
        }),
      },
      {
        relPath: "src/index.ts",
        content: `
          export * from "./a.js";
          export { helper as renamedHelper } from "./b.js";
        `,
      },
      {
        relPath: "src/a.ts",
        content: "export function aFn() { return 1; }",
      },
      {
        relPath: "src/b.ts",
        content: "export function helper() { return 2; }",
      },
    ]);

    const { units } = runDiscovery(path.join(root, "package.json"));
    const names = units.map((u) => u.name).sort();
    expect(names).toEqual(["aFn", "renamedHelper"]);
  });

  it("respects excludeNames (skipping `default`)", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: { ".": { types: "./dist/index.d.ts" } },
        }),
      },
      {
        relPath: "src/index.ts",
        content: `
          export default function Main() { return 1; }
          export function other() { return 2; }
        `,
      },
    ]);

    const project = new Project({ useInMemoryFileSystem: false });
    const { entries } = resolvePackageExports(path.join(root, "package.json"));
    const sf = project.addSourceFileAtPath(entries[0].sourceFile);
    const units = discoverUnits(
      sf,
      [
        {
          kind: "library",
          match: {
            type: "packageExports",
            packageJsonPath: path.join(root, "package.json"),
            excludeNames: ["default"],
          },
        },
      ],
      new ResolutionStore(),
    );
    expect(units.map((u) => u.name).sort()).toEqual(["other"]);
  });

  it("surfaces methods on a factory's object-literal return", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: { ".": { types: "./dist/index.d.ts" } },
        }),
      },
      {
        relPath: "src/index.ts",
        content: `
          export function createClient() {
            const project = {};
            return {
              project,
              fetchAll() { return 1; },
              create: (input: unknown) => 2,
              create2: function (input: unknown) { return 3; },
            };
          }
        `,
      },
    ]);

    const { units } = runDiscovery(path.join(root, "package.json"));
    const paths = units
      .map((u) => u.packageExportInfo?.exportPath.join("."))
      .sort();
    // createClient itself plus three method-shorthand / arrow / fn-expr
    // properties. `project` is a non-callable shorthand value, skipped.
    expect(paths).toEqual([
      "createClient",
      "createClient.create",
      "createClient.create2",
      "createClient.fetchAll",
    ]);
  });

  it("surfaces the functions of an object a factory's return has, one export path segment per member", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: { ".": { types: "./dist/index.d.ts" } },
        }),
      },
      {
        relPath: "src/index.ts",
        content: `
          export function createClient() {
            return { users: { list() { return []; } }, version: "1" };
          }
        `,
      },
    ]);

    const { units } = runDiscovery(path.join(root, "package.json"));
    const surfaced = units
      .map((u) => [u.name, u.packageExportInfo?.exportPath])
      .sort();
    expect(surfaced).toEqual([
      ["createClient", ["createClient"]],
      ["createClient.users.list", ["createClient", "users", "list"]],
    ]);
  });

  it("ignores nested function returns when surfacing", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: { ".": { types: "./dist/index.d.ts" } },
        }),
      },
      {
        relPath: "src/index.ts",
        content: `
          export function outer() {
            function helper() {
              return { unused() {} };
            }
            return { real() { return helper(); } };
          }
        `,
      },
    ]);

    const { units } = runDiscovery(path.join(root, "package.json"));
    const paths = units
      .map((u) => u.packageExportInfo?.exportPath.join("."))
      .sort();
    // helper's return-shape doesn't belong to outer, `unused` is not surfaced.
    expect(paths).toEqual(["outer", "outer.real"]);
  });

  it("surfaces public methods on a class declaration", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: { ".": { types: "./dist/index.d.ts" } },
        }),
      },
      {
        relPath: "src/index.ts",
        content: `
          export class ApiClient {
            get(path: string) { return path; }
            post(path: string, body: unknown) { return path; }
            private internal() { return 1; }
            #hidden() { return 2; }
            static create() { return new ApiClient(); }
          }
        `,
      },
    ]);

    const { units } = runDiscovery(path.join(root, "package.json"));
    const paths = units
      .map((u) => u.packageExportInfo?.exportPath.join("."))
      .sort();
    // get + post + static create. private + #hidden are skipped.
    // The class itself isn't a FunctionRoot, so no top-level
    // [ApiClient] unit yet: known gap (constructor synthesis).
    expect(paths).toEqual([
      "ApiClient.create",
      "ApiClient.get",
      "ApiClient.post",
    ]);
  });

  it("surfaces methods on a concise-arrow factory: () => ({ ... })", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: { ".": { types: "./dist/index.d.ts" } },
        }),
      },
      {
        relPath: "src/index.ts",
        content: `
          export const make = () => ({
            doIt() { return 1; },
          });
        `,
      },
    ]);

    const { units } = runDiscovery(path.join(root, "package.json"));
    const paths = units
      .map((u) => u.packageExportInfo?.exportPath.join("."))
      .sort();
    expect(paths).toEqual(["make", "make.doIt"]);
  });

  it("respects subPaths filter", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: {
            ".": { types: "./dist/index.d.ts" },
            "./schemas": { types: "./dist/schemas.d.ts" },
          },
        }),
      },
      { relPath: "src/index.ts", content: "export function foo() {}" },
      { relPath: "src/schemas.ts", content: "export function bar() {}" },
    ]);

    const project = new Project({ useInMemoryFileSystem: false });
    const { entries } = resolvePackageExports(path.join(root, "package.json"));
    const sources = entries.map((e) =>
      project.addSourceFileAtPath(e.sourceFile),
    );
    const pattern: DiscoveryPattern = {
      kind: "library",
      match: {
        type: "packageExports",
        packageJsonPath: path.join(root, "package.json"),
        subPaths: ["schemas"],
      },
    };
    const units = sources.flatMap((sf) =>
      discoverUnits(sf, [pattern], new ResolutionStore()),
    );
    expect(units.map((u) => u.name)).toEqual(["bar"]);
  });
});

// ---------------------------------------------------------------------------
// End-to-end through createTypeScriptAdapter
// ---------------------------------------------------------------------------

describe("packageExports — end-to-end summary", () => {
  let root: string | null = null;

  beforeEach(() => {
    clearPackageExportsCache();
  });

  afterEach(() => {
    if (root !== null) {
      cleanup(root);
      root = null;
    }
    clearPackageExportsCache();
  });

  it("produces a library summary with function-call package binding", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: { ".": { types: "./dist/index.d.ts" } },
        }),
      },
      {
        relPath: "tsconfig.json",
        content: JSON.stringify({
          compilerOptions: {
            target: "es2022",
            module: "esnext",
            moduleResolution: "bundler",
            strict: true,
          },
          include: ["src/**/*"],
        }),
      },
      {
        relPath: "src/index.ts",
        content: `
          export function foo(x: number) {
            if (x < 0) {
              throw new Error("negative");
            }
            return x * 2;
          }
        `,
      },
    ]);

    const pkgJson = path.join(root, "package.json");
    const pack: PatternPack = {
      name: "package-exports:@ex/lib",
      languages: ["typescript"],
      protocol: "in-process",
      discovery: [
        {
          kind: "library",
          match: { type: "packageExports", packageJsonPath: pkgJson },
        },
      ],
      terminals: [
        { kind: "return", match: { type: "returnStatement" }, extraction: {} },
        {
          kind: "throw",
          match: { type: "throwExpression" },
          extraction: {},
        },
      ],
      inputMapping: {
        type: "positionalParams",
        params: [{ position: 0, role: "arg0" }],
      },
    };

    const adapter = createTypeScriptAdapter({
      tsConfigFilePath: path.join(root, "tsconfig.json"),
      frameworks: [pack],
    });
    const summaries = await adapter.extractAll();

    const foo = summaries.find((s) => s.identity.name === "foo");
    expect(foo).toBeDefined();
    expect(foo?.kind).toBe("library");
    const binding = foo?.identity.boundaryBinding;
    expect(binding?.semantics).toEqual({
      name: "function-call",
      package: "@ex/lib",
      exportPath: ["foo"],
    });
    expect(binding?.transport).toBe("in-process");
    expect(binding?.recognition).toBe("package-exports:@ex/lib");
  });

  it("captures return-expression shape on returnStatement terminals", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: { ".": { types: "./dist/index.d.ts" } },
        }),
      },
      {
        relPath: "tsconfig.json",
        content: JSON.stringify({
          compilerOptions: {
            target: "es2022",
            module: "esnext",
            moduleResolution: "bundler",
            strict: true,
          },
          include: ["src/**/*"],
        }),
      },
      {
        relPath: "src/index.ts",
        content: `
          export function classify(x: number) {
            if (x < 0) {
              return "negative";
            }
            if (x === 0) {
              return "zero";
            }
            return "positive";
          }

          export function wrap(name: string) {
            return { kind: "box", name };
          }
        `,
      },
    ]);

    const pkgJson = path.join(root, "package.json");
    const pack: PatternPack = {
      name: "package-exports:@ex/lib",
      languages: ["typescript"],
      protocol: "in-process",
      discovery: [
        {
          kind: "library",
          match: { type: "packageExports", packageJsonPath: pkgJson },
        },
      ],
      terminals: [
        { kind: "return", match: { type: "returnStatement" }, extraction: {} },
      ],
      inputMapping: {
        type: "positionalParams",
        params: [{ position: 0, role: "arg0" }],
      },
    };

    const adapter = createTypeScriptAdapter({
      tsConfigFilePath: path.join(root, "tsconfig.json"),
      frameworks: [pack],
    });
    const summaries = await adapter.extractAll();

    const classify = summaries.find((s) => s.identity.name === "classify");
    const returnValues = classify?.transitions.map((t) =>
      t.output.type === "return" ? t.output.value : null,
    );
    // Each branch returns a distinct string literal, without the shape
    // fix these would all be null.
    expect(returnValues).toEqual([
      { type: "literal", value: "negative" },
      { type: "literal", value: "zero" },
      { type: "literal", value: "positive" },
    ]);

    const wrap = summaries.find((s) => s.identity.name === "wrap");
    const wrapReturn = wrap?.transitions[0].output;
    if (wrapReturn?.type !== "return") {
      throw new Error("expected return output");
    }
    expect(wrapReturn.value?.type).toBe("record");
  });

  it("extracts exports from src/body/index.ts and reports unresolved entries in RunUnread", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/lib",
          exports: {
            "./body": "./dist/body.js",
            "./ghost": "./dist/ghost.js",
            "./*": "./dist/*.js",
          },
        }),
      },
      {
        relPath: "tsconfig.json",
        content: JSON.stringify({
          compilerOptions: {
            target: "es2022",
            module: "esnext",
            moduleResolution: "bundler",
            strict: true,
          },
          include: ["src/**/*"],
        }),
      },
      {
        relPath: "src/body/index.ts",
        content: `
          export function parseBody(raw: string) {
            return raw.trim();
          }
        `,
      },
    ]);

    const pkgJson = path.join(root, "package.json");
    const pack: PatternPack = {
      name: "package-exports:@ex/lib",
      languages: ["typescript"],
      protocol: "in-process",
      discovery: [
        {
          kind: "library",
          match: { type: "packageExports", packageJsonPath: pkgJson },
        },
      ],
      terminals: [
        { kind: "return", match: { type: "returnStatement" }, extraction: {} },
      ],
      inputMapping: { type: "allPositional" },
    };

    const recordedUnread: RunUnread[] = [];
    const adapter = createTypeScriptAdapter({
      tsConfigFilePath: path.join(root, "tsconfig.json"),
      frameworks: [pack],
      onRunUnread: (recorded) => {
        recordedUnread.push(recorded);
      },
    });
    const summaries = await adapter.extractAll();

    const parseBody = summaries.find((s) => s.identity.name === "parseBody");
    expect(parseBody).toBeDefined();
    expect(parseBody?.identity.boundaryBinding?.semantics).toEqual({
      name: "function-call",
      package: "@ex/lib",
      exportPath: ["body", "parseBody"],
    });
    expect(recordedUnread[0]?.manifestsUnread).toEqual([
      {
        manifest: path.resolve(pkgJson),
        reason: 'suss doesn\'t read an entry with a pattern ("./*")',
      },
      {
        manifest: path.resolve(pkgJson),
        reason:
          'suss found no source file for the "./ghost" entry ("./dist/ghost.js")',
      },
    ]);
  });
});

// ---------------------------------------------------------------------------
// A barrel that re-exports a sibling workspace package
// ---------------------------------------------------------------------------

const workspaceTsconfig = JSON.stringify({
  compilerOptions: {
    target: "es2022",
    module: "esnext",
    moduleResolution: "bundler",
    strict: true,
  },
  include: ["packages/*/src/**/*"],
});

/**
 * Two workspace packages, where `@ex/outer` re-exports `double` from
 * `@ex/inner`, and an app that imports it through `@ex/outer`. Both
 * manifests point `types` at a built declaration file, and the outer
 * barrel resolves through node_modules to the inner one, which is how a
 * built monorepo looks to the compiler.
 */
function writeReExportingWorkspace(): string {
  const root = fs.realpathSync(
    writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({ name: "ex", workspaces: ["packages/*"] }),
      },
      { relPath: "tsconfig.json", content: workspaceTsconfig },
      {
        relPath: "packages/inner/package.json",
        content: JSON.stringify({
          name: "@ex/inner",
          exports: { ".": { types: "./dist/index.d.ts" } },
        }),
      },
      {
        relPath: "packages/inner/src/index.ts",
        content: `export { double } from "./core.js";`,
      },
      {
        relPath: "packages/inner/src/core.ts",
        content: `
          export function double(x: number) {
            if (x < 0) {
              throw new Error("negative");
            }
            return x * 2;
          }
        `,
      },
      {
        relPath: "packages/inner/dist/index.d.ts",
        content:
          "declare function double(x: number): number;\nexport { double };\n",
      },
      {
        relPath: "packages/outer/package.json",
        content: JSON.stringify({
          name: "@ex/outer",
          exports: { ".": { types: "./dist/index.d.ts" } },
        }),
      },
      {
        relPath: "packages/outer/src/index.ts",
        content: `export { double } from "@ex/inner";`,
      },
      {
        relPath: "packages/outer/dist/index.d.ts",
        content: `export { double } from "@ex/inner";\n`,
      },
      {
        relPath: "packages/app/package.json",
        content: JSON.stringify({ name: "@ex/app" }),
      },
      {
        relPath: "packages/app/src/use.ts",
        content: `
          import { double } from "@ex/outer";
          export function useIt(x: number) {
            return double(x);
          }
        `,
      },
    ]),
  );
  fs.mkdirSync(path.join(root, "node_modules/@ex"), { recursive: true });
  for (const name of ["inner", "outer"]) {
    fs.symlinkSync(
      path.join(root, "packages", name),
      path.join(root, "node_modules/@ex", name),
      "dir",
    );
  }
  return root;
}

describe("packageExports through a re-exported sibling package", () => {
  let root: string | null = null;

  beforeEach(() => {
    clearPackageExportsCache();
  });

  afterEach(() => {
    if (root !== null) {
      cleanup(root);
      root = null;
    }
    clearPackageExportsCache();
  });

  it("builds the unit on the sibling's source declaration, not its declaration file", async () => {
    root = writeReExportingWorkspace();
    const project = new Project({
      tsConfigFilePath: path.join(root, "tsconfig.json"),
    });
    const outer = project.getSourceFileOrThrow(
      path.join(root, "packages/outer/src/index.ts"),
    );
    const pattern: DiscoveryPattern = {
      kind: "library",
      match: {
        type: "packageExports",
        packageJsonPath: path.join(root, "packages/outer/package.json"),
      },
    };

    const units = discoverUnits(outer, [pattern], new ResolutionStore());

    expect(units.map((u) => u.name)).toEqual(["double"]);
    expect(units.map((u) => u.func?.getSourceFile().getFilePath())).toEqual([
      path.join(root, "packages/inner/src/core.ts"),
    ]);
    expect(units[0]?.packageExportInfo).toEqual({
      packageName: "@ex/outer",
      exportPath: ["double"],
    });
  });

  it("keeps the declaration when the sibling ships no source", async () => {
    root = writeReExportingWorkspace();
    fs.rmSync(path.join(root, "packages/inner/src"), { recursive: true });
    const project = new Project({
      tsConfigFilePath: path.join(root, "tsconfig.json"),
    });
    const outer = project.getSourceFileOrThrow(
      path.join(root, "packages/outer/src/index.ts"),
    );
    const pattern: DiscoveryPattern = {
      kind: "library",
      match: {
        type: "packageExports",
        packageJsonPath: path.join(root, "packages/outer/package.json"),
      },
    };

    const units = discoverUnits(outer, [pattern], new ResolutionStore());

    expect(units.map((u) => u.func?.getSourceFile().getFilePath())).toEqual([
      path.join(root, "packages/inner/dist/index.d.ts"),
    ]);
  });

  async function summariesOf(workspace: string): Promise<BehavioralSummary[]> {
    const pack: PatternPack = {
      name: "package-exports:@ex/outer",
      languages: ["typescript"],
      protocol: "in-process",
      discovery: [
        {
          kind: "library",
          match: {
            type: "packageExports",
            packageJsonPath: path.join(
              workspace,
              "packages/outer/package.json",
            ),
          },
        },
        {
          kind: "caller",
          match: { type: "packageImport", packages: ["@ex/outer"] },
        },
      ],
      terminals: [
        { kind: "return", match: { type: "returnStatement" }, extraction: {} },
        {
          kind: "throw",
          match: { type: "throwExpression" },
          extraction: {},
        },
      ],
      inputMapping: {
        type: "positionalParams",
        params: [{ position: 0, role: "arg0" }],
      },
    };

    const adapter = createTypeScriptAdapter({
      tsConfigFilePath: path.join(workspace, "tsconfig.json"),
      frameworks: [pack],
    });
    return adapter.extractAll();
  }

  it("pairs a consumer of the outer package with the one provider on the source", async () => {
    root = writeReExportingWorkspace();
    const summaries = await summariesOf(root);

    expect(summaries.filter((s) => s.location.file.includes("/dist/"))).toEqual(
      [],
    );

    const providers = summaries.filter(
      (s) => s.identity.name === "double" && s.kind === "library",
    );
    expect(providers).toHaveLength(1);
    const provider = providers[0] as BehavioralSummary;
    expect(provider.location.file).toMatch(/packages\/inner\/src\/core\.ts$/);
    expect(provider.transitions.length).toBeGreaterThan(0);

    const consumer = summaries.find((s) => s.identity.name === "useIt");
    expect(consumer?.kind).toBe("caller");
    const providerBinding = provider.identity.boundaryBinding;
    const consumerBinding = consumer?.identity.boundaryBinding;
    if (providerBinding === null || consumerBinding == null) {
      throw new Error("expected both sides to carry a binding");
    }
    expect(boundaryKey(providerBinding)).toBe("fn:@ex/outer::double");
    expect(boundaryKey(consumerBinding)).toBe(boundaryKey(providerBinding));
  });

  it("links the consumer's call to the provider on the source, not the declaration file", async () => {
    root = writeReExportingWorkspace();
    const summaries = await summariesOf(root);

    const provider = summaries.find(
      (s) => s.identity.name === "double" && s.kind === "library",
    );
    const consumer = summaries.find((s) => s.identity.name === "useIt");
    const calls = (consumer?.transitions ?? [])
      .flatMap((t) => t.effects)
      .filter((e) => e.type === "invocation" && e.callee === "double");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.type === "invocation" && calls[0].summary).toBe(
      provider?.identity.id,
    );
  });
});

// ---------------------------------------------------------------------------
// packageImport: consumer-side discovery
// ---------------------------------------------------------------------------

describe("discoverPackageImports", () => {
  let root: string | null = null;

  afterEach(() => {
    if (root !== null) {
      cleanup(root);
      root = null;
    }
  });

  it("emits one caller unit per (enclosing function × consumed binding)", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/consumer",
        }),
      },
      {
        relPath: "tsconfig.json",
        content: JSON.stringify({
          compilerOptions: {
            target: "es2022",
            module: "esnext",
            moduleResolution: "bundler",
            strict: true,
          },
          include: ["src/**/*"],
        }),
      },
      {
        relPath: "src/consumer.ts",
        content: `
          import { parseSummary, safeParseSummary } from "@suss/behavioral-ir";
          import { BehavioralSummarySchema } from "@suss/behavioral-ir/schemas";

          export function loadOne(input: unknown) {
            const s = parseSummary(input);
            return s;
          }

          export function loadSafely(input: unknown) {
            const r = safeParseSummary(input);
            if (!r.success) {
              throw new Error("bad");
            }
            return r.data;
          }

          export function validate(input: unknown) {
            return BehavioralSummarySchema.parse(input);
          }
        `,
      },
    ]);

    const project = new Project({
      tsConfigFilePath: path.join(root, "tsconfig.json"),
    });
    const sf = project.getSourceFileOrThrow(path.join(root, "src/consumer.ts"));

    const units = discoverUnits(
      sf,
      [
        {
          kind: "caller",
          match: {
            type: "packageImport",
            packages: ["@suss/behavioral-ir", "@suss/behavioral-ir/schemas"],
          },
        },
      ],
      new ResolutionStore(),
    );

    const summary = units.map((u) => ({
      name: u.name,
      info: u.packageExportInfo,
    }));
    // loadOne calls parseSummary; loadSafely calls safeParseSummary;
    // validate calls BehavioralSummarySchema.parse, a method on the
    // imported binding, attributed to exportPath
    // [BehavioralSummarySchema, parse].
    expect(summary).toContainEqual({
      name: "loadOne",
      info: {
        packageName: "@suss/behavioral-ir",
        exportPath: ["parseSummary"],
      },
    });
    expect(summary).toContainEqual({
      name: "loadSafely",
      info: {
        packageName: "@suss/behavioral-ir",
        exportPath: ["safeParseSummary"],
      },
    });
    expect(summary).toContainEqual({
      name: "validate",
      info: {
        packageName: "@suss/behavioral-ir",
        exportPath: ["schemas", "BehavioralSummarySchema", "parse"],
      },
    });
  });

  it("produces function-call binding with package + exportPath on summaries", async () => {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({
          name: "@ex/consumer",
        }),
      },
      {
        relPath: "tsconfig.json",
        content: JSON.stringify({
          compilerOptions: {
            target: "es2022",
            module: "esnext",
            moduleResolution: "bundler",
            strict: true,
          },
          include: ["src/**/*"],
        }),
      },
      {
        relPath: "src/consumer.ts",
        content: `
          import { parseSummary } from "@suss/behavioral-ir";
          export function loadOne(input: unknown) {
            return parseSummary(input);
          }
        `,
      },
    ]);

    const pack: PatternPack = {
      name: "package-import:@ex/consumer",
      languages: ["typescript"],
      protocol: "in-process",
      discovery: [
        {
          kind: "caller",
          match: {
            type: "packageImport",
            packages: ["@suss/behavioral-ir"],
          },
        },
      ],
      terminals: [
        { kind: "return", match: { type: "returnStatement" }, extraction: {} },
      ],
      inputMapping: {
        type: "positionalParams",
        params: [{ position: 0, role: "arg0" }],
      },
    };

    const adapter = createTypeScriptAdapter({
      tsConfigFilePath: path.join(root, "tsconfig.json"),
      frameworks: [pack],
    });
    const summaries = await adapter.extractAll();

    const loadOne = summaries.find((s) => s.identity.name === "loadOne");
    expect(loadOne).toBeDefined();
    expect(loadOne?.kind).toBe("caller");
    expect(loadOne?.identity.boundaryBinding?.semantics).toEqual({
      name: "function-call",
      package: "@suss/behavioral-ir",
      exportPath: ["parseSummary"],
    });
  });
});

// ---------------------------------------------------------------------------
// packageImport: factory / class / await binding tracking
// ---------------------------------------------------------------------------
//
// These tests lock in the consumer-side method-call attribution: when
// a local binding's value traces (one syntactic hop) back to a tracked
// import, method calls on that binding pair against
// `[..exportPath, methodName]`.

describe("discoverPackageImports — factory / class binding tracking", () => {
  let root: string | null = null;

  afterEach(() => {
    if (root !== null) {
      cleanup(root);
      root = null;
    }
  });

  function discover(source: string) {
    root = writeFixturePackage([
      {
        relPath: "package.json",
        content: JSON.stringify({ name: "@ex/consumer" }),
      },
      {
        relPath: "tsconfig.json",
        content: JSON.stringify({
          compilerOptions: {
            target: "es2022",
            module: "esnext",
            moduleResolution: "bundler",
            strict: true,
          },
          include: ["src/**/*"],
        }),
      },
      { relPath: "src/consumer.ts", content: source },
    ]);

    const project = new Project({
      tsConfigFilePath: path.join(root, "tsconfig.json"),
    });
    const sf = project.getSourceFileOrThrow(path.join(root, "src/consumer.ts"));

    return discoverUnits(
      sf,
      [
        {
          kind: "caller",
          match: { type: "packageImport", packages: ["@ex/lib"] },
        },
      ],
      new ResolutionStore(),
    ).map((u) => ({ name: u.name, info: u.packageExportInfo }));
  }

  it("tracks `const c = factory(); c.method(...)`", () => {
    const summary = discover(`
      import { createClient } from "@ex/lib";
      export function load() {
        const c = createClient();
        return c.fetchAll();
      }
    `);
    expect(summary).toContainEqual({
      name: "load",
      info: {
        packageName: "@ex/lib",
        exportPath: ["createClient", "fetchAll"],
      },
    });
  });

  it("tracks `const c = new Class(); c.method(...)`", () => {
    const summary = discover(`
      import { ApiClient } from "@ex/lib";
      export function load() {
        const c = new ApiClient();
        return c.get("/users");
      }
    `);
    expect(summary).toContainEqual({
      name: "load",
      info: { packageName: "@ex/lib", exportPath: ["ApiClient", "get"] },
    });
  });

  it("tracks `const c = await getClient(); c.method(...)`", () => {
    const summary = discover(`
      import { getClient } from "@ex/lib";
      export async function load() {
        const c = await getClient();
        return c.fetchAll();
      }
    `);
    expect(summary).toContainEqual({
      name: "load",
      info: { packageName: "@ex/lib", exportPath: ["getClient", "fetchAll"] },
    });
  });

  it("tracks one-shot `factory().method(...)`", () => {
    const summary = discover(`
      import { createClient } from "@ex/lib";
      export function load() {
        return createClient().fetchAll();
      }
    `);
    expect(summary).toContainEqual({
      name: "load",
      info: {
        packageName: "@ex/lib",
        exportPath: ["createClient", "fetchAll"],
      },
    });
  });

  it("tracks one-shot `new Class().method(...)`", () => {
    const summary = discover(`
      import { ApiClient } from "@ex/lib";
      export function load() {
        return new ApiClient().get("/users");
      }
    `);
    expect(summary).toContainEqual({
      name: "load",
      info: { packageName: "@ex/lib", exportPath: ["ApiClient", "get"] },
    });
  });

  it("tracks `(await getClient()).method(...)`", () => {
    const summary = discover(`
      import { getClient } from "@ex/lib";
      export async function load() {
        return (await getClient()).fetchAll();
      }
    `);
    expect(summary).toContainEqual({
      name: "load",
      info: { packageName: "@ex/lib", exportPath: ["getClient", "fetchAll"] },
    });
  });

  it("tracks plain destructured factory result: `const { method } = factory()`", () => {
    const summary = discover(`
      import { createClient } from "@ex/lib";
      export function load() {
        const { fetchAll } = createClient();
        return fetchAll();
      }
    `);
    expect(summary).toContainEqual({
      name: "load",
      info: {
        packageName: "@ex/lib",
        exportPath: ["createClient", "fetchAll"],
      },
    });
  });

  it("tracks aliased destructured factory result", () => {
    const summary = discover(`
      import { createClient } from "@ex/lib";
      export function load() {
        const { fetchAll: doIt } = createClient();
        return doIt();
      }
    `);
    expect(summary).toContainEqual({
      name: "load",
      info: {
        packageName: "@ex/lib",
        exportPath: ["createClient", "fetchAll"],
      },
    });
  });

  it("emits one unit per (function × method) when multiple methods are called on the same binding", () => {
    const summary = discover(`
      import { createClient } from "@ex/lib";
      export function load() {
        const c = createClient();
        c.fetchAll();
        c.create({});
      }
    `);
    expect(summary).toContainEqual({
      name: "load",
      info: {
        packageName: "@ex/lib",
        exportPath: ["createClient", "fetchAll"],
      },
    });
    expect(summary).toContainEqual({
      name: "load",
      info: {
        packageName: "@ex/lib",
        exportPath: ["createClient", "create"],
      },
    });
  });

  it("collapses repeated calls of the same method on the same binding", () => {
    const summary = discover(`
      import { createClient } from "@ex/lib";
      export function load() {
        const c = createClient();
        c.fetchAll();
        c.fetchAll();
        c.fetchAll();
      }
    `);
    const matching = summary.filter(
      (s) =>
        s.name === "load" &&
        s.info?.exportPath.join(".") === "createClient.fetchAll",
    );
    expect(matching).toHaveLength(1);
  });

  it("does NOT track method calls on bindings whose initializer isn't a tracked import", () => {
    const summary = discover(`
      import { createClient } from "@ex/lib";
      function unrelated() { return { fetchAll: () => 1 }; }
      export function load() {
        const c = unrelated();
        return c.fetchAll();
      }
    `);
    // unrelated() doesn't trace to @ex/lib, c.fetchAll() is invisible.
    expect(summary).toHaveLength(0);
  });

  it("scopes bindings to enclosing function — sibling functions don't clobber", () => {
    const summary = discover(`
      import { createA, createB } from "@ex/lib";
      export function loadA() {
        const c = createA();
        return c.method();
      }
      export function loadB() {
        const c = createB();
        return c.method();
      }
    `);
    expect(summary).toContainEqual({
      name: "loadA",
      info: { packageName: "@ex/lib", exportPath: ["createA", "method"] },
    });
    expect(summary).toContainEqual({
      name: "loadB",
      info: { packageName: "@ex/lib", exportPath: ["createB", "method"] },
    });
    // Cross-pollination would show up as loadA having a createB.method
    // unit (or vice versa).
    const cross = summary.filter(
      (s) =>
        (s.name === "loadA" &&
          s.info?.exportPath.join(".") === "createB.method") ||
        (s.name === "loadB" &&
          s.info?.exportPath.join(".") === "createA.method"),
    );
    expect(cross).toHaveLength(0);
  });

  it("resolves through closure capture — outer binding visible in inner function", () => {
    const summary = discover(`
      import { createClient } from "@ex/lib";
      export function outer() {
        const c = createClient();
        function inner() {
          return c.fetchAll();
        }
        return inner();
      }
    `);
    expect(summary).toContainEqual({
      name: "inner",
      info: {
        packageName: "@ex/lib",
        exportPath: ["createClient", "fetchAll"],
      },
    });
  });

  it("inner shadowing — nested binding overrides outer binding of same name", () => {
    const summary = discover(`
      import { createA, createB } from "@ex/lib";
      export function outer() {
        const c = createA();
        function inner() {
          const c = createB();
          return c.method();
        }
        return inner();
      }
    `);
    // inner's c shadows outer's c; the .method() call resolves to createB.
    expect(summary).toContainEqual({
      name: "inner",
      info: { packageName: "@ex/lib", exportPath: ["createB", "method"] },
    });
    const wrong = summary.filter(
      (s) =>
        s.name === "inner" && s.info?.exportPath.join(".") === "createA.method",
    );
    expect(wrong).toHaveLength(0);
  });
});
